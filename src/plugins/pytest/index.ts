// The pytest test runner plugin. It reports what pytest did; the core decides what it means.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileCoverage, TestResult, TestRunnerPlugin, TestRunReport } from '../types.js';
import { coveragePath } from './coverage.js';

/** Evidry's own folder inside the project in the temporary copy. */
const FOLDER = '.evidry-pytest';
const RESULT = `${FOLDER}/result.json`;

interface Recorded {
  tests: TestResult[];
  loadErrors: TestRunReport['loadErrors'];
  coverage: Record<string, FileCoverage> | null;
}

const slashes = (path: string) => path.replaceAll('\\', '/');

export const pytestRunner: TestRunnerPlugin = {
  runner: 'pytest',

  async run(session, request = {}) {
    const folder = join(session.dir, FOLDER);
    mkdirSync(folder, { recursive: true });
    copyFileSync(
      fileURLToPath(new URL('../../../runtime/pytest/evidry_pytest.py', import.meta.url)),
      join(folder, 'evidry_pytest.py'),
    );
    rmSync(join(folder, 'result.json'), { force: true });

    const wanted = request.files?.map(slashes);
    const missing = (wanted ?? []).filter((file) => !existsSync(join(session.dir, file)));
    const files = (wanted ?? []).filter((file) => !missing.includes(file));
    const notFound = missing.map((file) => ({ file, message: 'There is no such file.' }));

    // Python and the project's own tools look in their own folders; ours only adds the reporter,
    // and coverage.py when the project has none.
    const added = request.coverage ? await coveragePath(session) : undefined;
    // A container is Linux, whatever this machine is.
    const separator = session.contained ? ':' : delimiter;
    const result = await session.run({
      command: session.python!,
      args: ['-m', 'pytest', '-p', 'evidry_pytest', '-p', 'no:cacheprovider', '-q', ...files],
      env: {
        PYTHONPATH: [...(request.importFirst ?? []), FOLDER, ...(added ? [added] : [])].join(separator),
        PYTHONUTF8: '1',
        ...(request.coverage ? { EVIDRY_COVERAGE: '1' } : {}),
      },
      timeoutSeconds: request.timeoutSeconds,
      outputs: [RESULT],
    });

    const output = result.stdout + result.stderr;
    const nothing = { tests: [], loadErrors: [], output };
    if (result.timedOut) return { status: 'timeout', ...nothing };
    const file = join(session.dir, RESULT);
    // Without the file, pytest did not get as far as running (a usage error, or a crash).
    if (result.outOfMemory || !existsSync(file)) return { status: 'crashed', ...nothing };
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as Recorded;

    const loadErrors = [...recorded.loadErrors, ...notFound];
    const reported = new Set([...recorded.tests, ...recorded.loadErrors].map((item) => item.file));
    for (const path of files) {
      if (!reported.has(path)) {
        loadErrors.push({ file: path, message: 'pytest found no tests in it.' });
      }
    }

    return {
      status: 'completed',
      tests: recorded.tests,
      loadErrors,
      coverage: request.coverage ? (recorded.coverage ?? {}) : undefined,
      output,
    };
  },
};
