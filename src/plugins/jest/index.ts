// The Jest test runner plugin. It reports what Jest did; the core decides what it means.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIstanbulCoverage } from '../istanbul.js';
import type { TestResult, TestRunnerPlugin, TestRunReport } from '../types.js';

/** Where this plugin's own files go inside the project in the temporary copy. */
export const JEST_FOLDER = '.evidry-jest';
const RESULT = `${JEST_FOLDER}/result.json`;
const COVERAGE = `${JEST_FOLDER}/coverage`;

interface Recorded {
  cwd: string;
  tests: TestResult[];
  loadErrors: TestRunReport['loadErrors'];
}

const slashes = (path: string) => path.replaceAll('\\', '/');

/** Jest takes file names as patterns to match against paths, so a name is made to match itself. */
const pattern = (file: string) => slashes(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function prepare(dir: string): void {
  const folder = join(dir, JEST_FOLDER);
  mkdirSync(folder, { recursive: true });
  const runtime = new URL('../../../runtime/jest/', import.meta.url);
  for (const name of readdirSync(runtime)) copyFileSync(fileURLToPath(new URL(name, runtime)), join(folder, name));
  for (const old of ['result.json', 'marks', 'coverage']) rmSync(join(folder, old), { recursive: true, force: true });
}

export const jestRunner: TestRunnerPlugin = {
  runner: 'jest',

  async run(session, request = {}) {
    prepare(session.dir);
    const wanted = request.files?.map(slashes);
    const coverage = request.coverage
      ? ['--coverage', '--coverageReporters=json', `--coverageDirectory=${COVERAGE}`]
      : ['--coverage=false'];
    const result = await session.run({
      command: session.node,
      args: [
        `${JEST_FOLDER}/run.cjs`,
        '--ci',
        '--no-watchman',
        `--cacheDirectory=${JEST_FOLDER}/cache`,
        ...coverage,
        ...(wanted ?? []).map(pattern),
      ],
      env: { FORCE_COLOR: '0' },
      timeoutSeconds: request.timeoutSeconds,
      outputs: [RESULT, ...(request.coverage ? [COVERAGE] : [])],
    });

    const output = result.stdout + result.stderr;
    const nothing = { tests: [], loadErrors: [], output };
    if (result.timedOut) return { status: 'timeout', ...nothing };
    const file = join(session.dir, RESULT);
    // When no file matches, Jest says so and stops without telling its reporters.
    const none = !existsSync(file) && !result.outOfMemory && /No tests found/.test(output);
    if (result.outOfMemory || (!existsSync(file) && !none)) return { status: 'crashed', ...nothing };
    const recorded: Recorded = none
      ? { cwd: session.dir, tests: [], loadErrors: [] }
      : (JSON.parse(readFileSync(file, 'utf8')) as Recorded);

    // A pattern matches parts of paths, so keep only the files that were asked for.
    const asked = (path: string) => !wanted || wanted.includes(path);
    const tests = recorded.tests.filter((test) => asked(test.file));
    const loadErrors = recorded.loadErrors.filter((error) => asked(error.file));
    const reported = new Set([...tests, ...loadErrors].map((item) => item.file));
    for (const path of wanted ?? []) {
      if (!reported.has(path)) {
        loadErrors.push({ file: path, message: "Jest did not run it; its settings may not include this file." });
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
