// The shared plugin checks, run against the stub plugins and the booking sample.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { createSession, findPython } from '../../src/plugins/session.js';
import type { LanguagePlugin, TestRunnerPlugin } from '../../src/plugins/types.js';
import { createRunner, type Runner, type Workspace } from '../../src/runner/index.js';
import { loadSettings } from '../../src/settings.js';
import { folder } from '../runner/helpers.js';
import { type Fixture, type Harness, languageChecks, runnerChecks } from './checks.js';
import { stubLanguage, stubRunner } from './stub/plugins.js';

const samples = fileURLToPath(new URL('../../samples/', import.meta.url));
const repository = join(samples, 'repo', 'booking-js');
const expected = parse(readFileSync(join(samples, 'expected', 'booking-js.yaml'), 'utf8')) as {
  existing_tests: Record<string, { result: 'pass' | 'fail' | 'flaky' }>;
};

const head = "const { book, price } = require('../src/booking');\nconst room = { capacity: 2, rate: 10000 };\n";

const fixture: Fixture = {
  repository,
  project: { path: '.', language: 'javascript', test_runner: 'jest' },
  existingTests: Object.fromEntries(
    Object.entries(expected.existing_tests).map(([name, { result }]) => [name, result]),
  ),
  existingTestFile: 'test/booking.test.js',
  sourceFile: 'src/booking.js',
  functions: [
    { name: 'checkGuests', startLine: 3, endLine: 7 },
    { name: 'price', startLine: 15, endLine: 19 },
  ],
  target: 'price',
  context: ['src/dates.js', 'test/booking.test.js'],
  names: { holds: 'holds', broken: 'broken', neverStarts: 'never starts', hangs: 'hangs' },
  tests: {
    assertion: "it('holds', () => expect(1).toBe(1));\nit('broken', () => expect(1).toBe(2));\n",
    syntaxError: 'it(\n',
    setupError:
      "describe('s', () => {\n  beforeEach(() => { throw new Error('no setup'); });\n  it('never starts', () => {});\n});\n",
    loop: "it('loops', () => { for (;;); });\n",
    hang: "it('hangs', () => new Promise(() => {}), 300);\n",
    strong: `${head}
it('charges each night', () => expect(price(room, '2027-03-01', '2027-03-04')).toBe(30000));
it('charges eight nights', () => expect(price(room, '2027-03-01', '2027-03-09')).toBe(72000));
`,
    weak: `${head}
it('charges something', () => expect(price(room, '2027-03-01', '2027-03-04')).toBeDefined());
`,
  },
  edit: { find: 'room.rate * count', replace: 'room.rate + count' },
};

let runner: Runner;
const copies: Workspace[] = [];
beforeAll(async () => {
  runner = await createRunner(repository, { ...loadSettings(repository), isolation: 'none' });
});
afterEach(() => copies.splice(0).forEach((copy) => copy.dispose()));
afterAll(() => copies.splice(0).forEach((copy) => copy.dispose()));

const harness: Harness = {
  fixture,
  session() {
    const copy = runner.copy();
    copies.push(copy);
    return createSession(repository, runner, copy, fixture.project);
  },
};

describe('the stub test runner plugin', () => {
  it.each(runnerChecks)('$name', (check) => check.run(stubRunner, harness), 60_000);
});

describe('the stub language plugin', () => {
  it.each(languageChecks(stubRunner))('$name', (check) => check.run(stubLanguage, harness), 90_000);
});

// The checks are only worth something if a wrong plugin fails them.
describe('the checks catch a plugin that is wrong', () => {
  const failures = async <P>(checks: { name: string; run(p: P, h: Harness): Promise<void> }[], plugin: P) => {
    const failed: string[] = [];
    for (const check of checks) {
      await check.run(plugin, harness).catch(() => failed.push(check.name));
      copies.splice(0).forEach((copy) => copy.dispose());
    }
    return failed;
  };

  const wrongRunner = (change: (report: Awaited<ReturnType<TestRunnerPlugin['run']>>) => void) => ({
    ...stubRunner,
    run: async (...args: Parameters<TestRunnerPlugin['run']>) => {
      const report = await stubRunner.run(...args);
      change(report);
      return report;
    },
  });

  it('that calls setup errors failed tests', async () => {
    const plugin = wrongRunner((report) => {
      for (const test of report.tests) if (test.outcome === 'error') test.outcome = 'failed';
    });
    const only = runnerChecks.filter((check) => check.name.includes('setup'));
    expect(await failures(only, plugin)).toHaveLength(1);
  }, 60_000);

  it('that hides load errors', async () => {
    const plugin = wrongRunner((report) => void (report.loadErrors = []));
    const only = runnerChecks.filter((check) => check.name.includes('cannot load'));
    expect(await failures(only, plugin)).toHaveLength(1);
  }, 60_000);

  it('that claims every planted bug was caught', async () => {
    const plugin: LanguagePlugin = {
      ...stubLanguage,
      async plantBugs(...args) {
        const report = await stubLanguage.plantBugs(...args);
        for (const file of Object.values(report.files)) {
          for (const mutant of file.mutants) Object.assign(mutant, { status: 'Killed', killedBy: ['nobody'] });
        }
        return report;
      },
    };
    const only = languageChecks(stubRunner).filter((check) => /caught|weak/.test(check.name));
    expect(await failures(only, plugin)).toHaveLength(2);
  }, 90_000);

  it('that writes its test over an existing file', async () => {
    const plugin: LanguagePlugin = { ...stubLanguage, testFile: async () => 'test/booking.test.js' };
    const only = languageChecks(stubRunner).filter((check) => check.name.includes('new test file'));
    expect(await failures(only, plugin)).toHaveLength(1);
  });
});

describe('the Python interpreter without a container', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses EVIDRY_PYTHON, or else the project's virtual environment, or else Python on the path", () => {
    vi.stubEnv('EVIDRY_PYTHON', '');
    const inside = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
    const root = folder({ [`api/${inside}`]: '' });
    expect(findPython(root, 'api')).toBe(join(root, 'api', inside));
    expect(findPython(folder(), '.')).toMatch(/^python3?$/);
    vi.stubEnv('EVIDRY_PYTHON', 'my-python');
    expect(findPython(root, 'api')).toBe('my-python');
  });
});
