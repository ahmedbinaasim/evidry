// The Vitest test runner plugin. It reports what Vitest did; the core decides what it means.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIstanbulCoverage } from '../istanbul.js';
import type { TestResult, TestRunnerPlugin, TestRunReport } from '../types.js';
import { attachCoverage, VITEST_FOLDER as FOLDER } from './coverage.js';

const RESULT = `${FOLDER}/result.json`;
const COVERAGE = `${FOLDER}/coverage`;

interface Recorded {
  cwd: string;
  tests: TestResult[];
  loadErrors: TestRunReport['loadErrors'];
  unhandled: { file: string | null; message: string }[];
}

const slashes = (path: string) => path.replaceAll('\\', '/');

function prepare(dir: string): void {
  const folder = join(dir, FOLDER);
  mkdirSync(folder, { recursive: true });
  const runtime = new URL('../../../runtime/vitest/', import.meta.url);
  for (const name of readdirSync(runtime)) copyFileSync(fileURLToPath(new URL(name, runtime)), join(folder, name));
  rmSync(join(folder, 'result.json'), { force: true });
}

export const vitestRunner: TestRunnerPlugin = {
  runner: 'vitest',

  async run(session, request = {}) {
    prepare(session.dir);
    const attached = request.coverage ? await attachCoverage(session) : {};
    const wanted = request.files?.map(slashes);
    const coverage = request.coverage
      ? [
          '--coverage.enabled=true',
          '--coverage.provider=v8',
          '--coverage.reporter=json',
          `--coverage.reportsDirectory=${COVERAGE}`,
          '--coverage.reportOnFailure=true',
        ]
      : ['--coverage.enabled=false'];
    const result = await session.run({
      command: session.node,
      args: [`${FOLDER}/run.mjs`, 'run', `--reporter=./${FOLDER}/reporter.mjs`, ...coverage, ...(wanted ?? [])],
      env: { FORCE_COLOR: '0', ...attached },
      timeoutSeconds: request.timeoutSeconds,
      outputs: [RESULT, ...(request.coverage ? [COVERAGE] : [])],
    });

    const output = result.stdout + result.stderr;
    const nothing = { tests: [], loadErrors: [], output };
    if (result.timedOut) return { status: 'timeout', ...nothing };
    const file = join(session.dir, RESULT);
    if (result.outOfMemory || !existsSync(file)) return { status: 'crashed', ...nothing };
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as Recorded;

    // File filters match parts of names, so keep only what was asked for.
    const asked = (path: string) => !wanted || wanted.includes(path);
    const tests = recorded.tests.filter((test) => asked(test.file));
    const loadErrors = recorded.loadErrors.filter((error) => asked(error.file));
    const reported = new Set([...tests, ...loadErrors].map((item) => item.file));
    for (const path of wanted ?? []) {
      if (!reported.has(path)) {
        loadErrors.push({ file: path, message: "Vitest did not run it; its settings may not include this file." });
      }
    }

    // An error outside any test makes the tests of that file unreliable.
    for (const error of recorded.unhandled) {
      if (error.file === null) return { status: 'crashed', ...nothing };
      for (const test of tests) {
        if (test.file === error.file && test.outcome === 'passed') {
          test.outcome = 'error';
          test.failure = { message: error.message, assertion: false };
        }
      }
    }

    return {
      status: 'completed',
      tests,
      loadErrors,
      coverage: request.coverage
        ? readIstanbulCoverage(join(session.dir, COVERAGE, 'coverage-final.json'), recorded.cwd)
        : undefined,
      output,
    };
  },
};
