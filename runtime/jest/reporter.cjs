// Copied into the project's temporary copy and given to Jest as a reporter. It records what
// happened to each test file and test in result.json beside itself, together with the notes the
// setup file made about where each error came from.
const { existsSync, readFileSync, realpathSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join, relative } = require('node:path');

const out = join(__dirname, 'result.json');
const cwd = realpathSync(process.cwd());
const slashes = (path) => path.split('\\').join('/');
// eslint-disable-next-line no-control-regex -- colour codes start with the escape character
const ansi =/\u001b\[[0-9;]*m/g;
const message = (text) => String(text).replace(ansi, '').slice(0, 4000);

function path(absolute) {
  for (const base of [cwd, process.cwd()]) {
    const found = slashes(relative(base, absolute));
    if (!found.startsWith('..')) return found;
  }
  return slashes(absolute);
}

/** What was noted about each test of one file, by full name. */
function notes(file) {
  const found = new Map();
  const source = join(__dirname, 'marks', `${createHash('sha1').update(file).digest('hex')}.jsonl`);
  if (!existsSync(source)) return found;
  for (const line of readFileSync(source, 'utf8').split('\n')) {
    if (!line) continue;
    const { name, kind } = JSON.parse(line);
    found.set(name, (found.get(name) ?? new Set()).add(kind));
  }
  return found;
}

function assertion(detail) {
  return Boolean(detail?.matcherResult) || ['AssertionError', 'JestAssertionError'].includes(detail?.name);
}

function describe(test, kinds) {
  if (test.status === 'passed') return kinds.has('after') || kinds.has('outside') ? 'error' : 'passed';
  if (test.status !== 'failed') return 'skipped';
  // Setting up failed, so the test says nothing about the code, whatever the test itself did.
  if (kinds.has('before') || kinds.has('outside')) return 'error';
  if (kinds.has('timeout')) return 'timeout';
  // A teardown failure alone says nothing either; the body may have failed as well.
  return kinds.has('after') && !kinds.has('body') ? 'error' : 'failed';
}

class EvidryReporter {
  onRunComplete(_contexts, results) {
    const report = { cwd, tests: [], loadErrors: [], unhandled: [] };
    const seen = new Map();
    for (const suite of results.testResults) {
      const file = path(suite.testFilePath);
      if (suite.testResults.length === 0) {
        if (suite.testExecError || suite.failureMessage) {
          report.loadErrors.push({
            file,
            message: message(suite.failureMessage || suite.testExecError?.message || 'The file could not be loaded.'),
          });
        }
        continue;
      }
      const marked = notes(suite.testFilePath);
      // An error outside every test, such as in afterAll, makes the tests of the file unreliable.
      const unreliable = suite.testExecError ? message(suite.testExecError.stack || suite.testExecError.message) : null;
      for (const test of suite.testResults) {
        let id = `${file}::${test.fullName}`;
        const count = (seen.get(id) ?? 0) + 1;
        seen.set(id, count);
        if (count > 1) id += ` (${count})`;
        let outcome = describe(test, marked.get(test.fullName) ?? new Set());
        const detail = test.failureDetails?.[0];
        let failure;
        if (outcome !== 'passed' && outcome !== 'skipped') {
          failure = {
            message: message(detail?.message ?? test.failureMessages?.[0] ?? 'The test failed.'),
            assertion: outcome === 'failed' && assertion(detail),
          };
        } else if (outcome === 'passed' && unreliable) {
          outcome = 'error';
          failure = { message: unreliable, assertion: false };
        } else if (outcome === 'error') {
          failure = { message: 'An error was thrown outside the test.', assertion: false };
        }
        report.tests.push({ id, file, name: test.title, outcome, ...(failure && { failure }) });
      }
    }
    writeFileSync(out, JSON.stringify(report));
  }
}

module.exports = EvidryReporter;
