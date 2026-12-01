// Copied into the project's temporary copy and given to Vitest as its reporter. It records
// what happened to each test file and test in result.json beside itself.
import { writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('./result.json', import.meta.url));
const path = (absolute) => relative(process.cwd(), absolute).split('\\').join('/');
const message = (error) => `${error?.name ?? 'Error'}: ${error?.message ?? error}`.slice(0, 4000);

/** A hook that was running when something went wrong is still marked as running. */
const unfinished = (hooks, ...names) => names.some((name) => hooks?.[name] && hooks[name] !== 'pass');

/** Vitest 5 names these errors; Vitest 4 only says so in the message. */
const timedOut = (error, what) =>
  error?.name === `${what}TimeoutError` || String(error?.message).startsWith(`${what} timed out in `);

function suiteFailed(test) {
  for (let at = test.parent; at && at.type === 'suite'; at = at.parent) {
    if (at.errors().length) return true;
  }
  return false;
}

function outcome(test, module) {
  const { state, errors = [] } = test.result();
  if (state === 'passed') return 'passed';
  if (state !== 'failed') return module.errors().length || suiteFailed(test) ? 'error' : 'skipped';
  const hooks = test.task?.result?.hooks;
  if (timedOut(errors[0], 'Hook')) return 'error';
  if (unfinished(hooks, 'beforeAll', 'beforeEach')) return 'error';
  // A teardown failure alone says nothing about the code; the body may have failed as well.
  if (unfinished(hooks, 'afterEach', 'afterAll') && errors.length < 2) return 'error';
  return timedOut(errors[0], 'Test') ? 'timeout' : 'failed';
}

export default class EvidryReporter {
  onTestRunEnd(modules, unhandled) {
    const report = { cwd: process.cwd(), tests: [], loadErrors: [], unhandled: [] };
    const seen = new Map();
    for (const module of modules) {
      const file = path(module.moduleId);
      const tests = [...module.children.allTests()];
      if (tests.length === 0 && module.errors().length) {
        report.loadErrors.push({ file, message: message(module.errors()[0]) });
      }
      const project = module.project?.name ? `${module.project.name}: ` : '';
      for (const test of tests) {
        let id = `${project}${file}::${test.fullName}`;
        const count = (seen.get(id) ?? 0) + 1;
        seen.set(id, count);
        if (count > 1) id += ` (${count})`;
        const result = outcome(test, module);
        const error = test.result().errors?.[0] ?? module.errors()[0];
        report.tests.push({
          id,
          file,
          name: test.name,
          outcome: result,
          ...(error && result !== 'passed' && {
            failure: { message: message(error), assertion: error.name === 'AssertionError' },
          }),
        });
      }
    }
    // Errors thrown outside any test. Vitest names the file when it knows it.
    report.unhandled = unhandled.map((error) => ({
      file: error?.VITEST_TEST_PATH ? path(error.VITEST_TEST_PATH) : null,
      message: message(error),
    }));
    writeFileSync(out, JSON.stringify(report));
  }
}
