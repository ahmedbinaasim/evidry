// Checks that the sample projects behave as samples/expected says (spec section 15.1).
// Running them needs each project's dependencies: `npm run check:samples`.
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createRunner, type Runner, type Workspace } from '../src/runner/index.js';
import { loadSettings } from '../src/settings.js';

const samples = fileURLToPath(new URL('../samples/', import.meta.url));
const repo = join(samples, 'repo');
const python = process.env.EVIDRY_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');

interface Expected {
  document: string;
  rules: Record<string, { says: string; code: 'obeys' | 'breaks' }>;
  open_questions: string[];
  conflicts: [string, string][];
  existing_tests: Record<string, { result: 'pass' | 'fail' | 'flaky' }>;
}

type Outcomes = Record<string, 'pass' | 'fail'>;

const expected = (name: string) =>
  parse(readFileSync(join(samples, 'expected', `${name}.yaml`), 'utf8')) as Expected;

/** How to run a project's tests, or one oracle file, and read what each test did. */
const projects = {
  'shop-ts': {
    oracle: ['shop-ts.oracle.ts', 'test/oracle.test.ts'],
    command: (file?: string) => ({
      command: process.execPath,
      args: ['node_modules/vitest/vitest.mjs', 'run', '--reporter=json', '--outputFile=result.json', ...(file ? [file] : [])],
    }),
  },
  'booking-js': {
    oracle: ['booking-js.oracle.js', 'test/oracle.test.js'],
    command: (file?: string) => ({
      command: process.execPath,
      args: ['node_modules/jest/bin/jest.js', '--json', '--outputFile=result.json', ...(file ? [file] : [])],
    }),
  },
  'library-py': {
    oracle: ['library-py.oracle.py', 'tests/test_oracle.py'],
    command: (file?: string) => ({
      command: python,
      args: ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '--junitxml=result.xml', ...(file ? [file] : [])],
    }),
  },
} as const;

type Name = keyof typeof projects;
const names = Object.keys(projects) as Name[];

function outcomes(name: Name, dir: string): Outcomes {
  const found: Outcomes = {};
  if (name === 'library-py') {
    const xml = readFileSync(join(dir, 'result.xml'), 'utf8');
    // The space matters: classname="..." comes first and also ends in name="...".
    for (const [, test, body] of xml.matchAll(/<testcase [^>]*? name="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      found[test!] = /<(failure|error)\b/.test(body ?? '') ? 'fail' : 'pass';
    }
    return found;
  }
  const report = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) as {
    testResults: { assertionResults: { title: string; status: string }[] }[];
  };
  for (const file of report.testResults) {
    for (const test of file.assertionResults) found[test.title] = test.status === 'passed' ? 'pass' : 'fail';
  }
  return found;
}

describe('the sample projects, as written', () => {
  it.each(names)('%s covers every kind of case', (name) => {
    const { rules, open_questions, conflicts, existing_tests, document } = expected(name);
    const kinds = Object.values(rules).map((rule) => rule.code);
    expect(kinds).toContain('obeys');
    expect(kinds).toContain('breaks');
    expect(open_questions.length).toBeGreaterThan(0);
    expect(conflicts.length).toBeGreaterThan(0);
    const results = Object.values(existing_tests).map((test) => test.result);
    expect(results).toEqual(expect.arrayContaining(['pass', 'flaky', 'fail']));

    // Quoted statements must be in the requirement, however its lines are wrapped.
    const text = readFileSync(join(repo, name, document), 'utf8').replace(/\s+/g, ' ');
    for (const quoted of [...open_questions, ...conflicts.flat()]) expect(text).toContain(quoted);
  });

  it('have settings that load, alone and together', () => {
    expect(loadSettings(repo).projects.map((project) => project.path)).toEqual(names);
    for (const name of names) expect(loadSettings(join(repo, name)).projects).toHaveLength(1);
  });
});

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('the sample projects, run', () => {
  describe.each(names)('%s', (name) => {
    const project = projects[name];
    const output = name === 'library-py' ? 'result.xml' : 'result.json';
    let runner: Runner;
    let copy: Workspace;

    beforeAll(async () => {
      const root = join(repo, name);
      if (name !== 'library-py' && !existsSync(join(root, 'node_modules'))) {
        throw new Error(`Run "npm ci" in samples/repo/${name} first.`);
      }
      runner = await createRunner(root, { ...loadSettings(root), isolation: 'none' });
      copy = runner.copy();
    }, 120_000);
    afterAll(() => copy?.dispose());

    const run = async (file?: string) => {
      const result = await runner.run(copy, { ...project.command(file), outputs: [output], timeoutSeconds: 90 });
      if (!existsSync(join(copy.dir, output))) throw new Error(result.stdout + result.stderr);
      return outcomes(name, copy.dir);
    };

    it('has existing tests that behave as listed', async () => {
      const wanted = expected(name).existing_tests;
      const seen = new Map<string, Set<string>>();
      const flaky = Object.keys(wanted).filter((test) => wanted[test]!.result === 'flaky');
      // A flaky test is a coin toss: the chance of 24 runs all landing the same way is tiny.
      for (let round = 0; round < 24; round++) {
        const found = await run();
        expect(Object.keys(found).sort()).toEqual(Object.keys(wanted).sort());
        for (const [test, result] of Object.entries(found)) {
          seen.set(test, (seen.get(test) ?? new Set()).add(result));
        }
        if (flaky.every((test) => seen.get(test)!.size === 2)) break;
      }
      for (const [test, { result }] of Object.entries(wanted)) {
        const got = [...seen.get(test)!].sort();
        expect(got, test).toEqual(result === 'flaky' ? ['fail', 'pass'] : [result]);
      }
    }, 600_000);

    it('obeys and breaks the rules as listed', async () => {
      const [source, target] = project.oracle;
      cpSync(join(samples, 'expected', source), join(copy.dir, target));
      const found = await run(target);
      const wanted = Object.fromEntries(
        Object.entries(expected(name).rules).map(([rule, { code }]) => [
          name === 'library-py' ? `test_${rule.replaceAll('-', '_')}` : rule,
          code === 'obeys' ? 'pass' : 'fail',
        ]),
      );
      expect(found).toEqual(wanted);
    }, 120_000);
  });
});
