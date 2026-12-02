// The checks every plugin must pass (spec section 13). A plugin is checked against a sample
// project; a fixture says what that sample holds and gives test files in its language.
// Each check is a plain function that throws, so the checks themselves can be tested.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import type {
  LanguagePlugin,
  MutationReport,
  Project,
  SourceFunction,
  TestRunnerPlugin,
  TestRunReport,
} from '../../src/plugins/types.js';
import type { Session } from '../../src/plugins/session.js';

export interface Fixture {
  /** The sample project in the repository, which nothing may change. */
  repository: string;
  project: Project;
  /** The sample's own tests by name, as listed in samples/expected. */
  existingTests: Record<string, 'pass' | 'fail' | 'flaky'>;
  existingTestFile: string;
  sourceFile: string;
  /** Functions the language plugin must find in sourceFile, with their first and last lines. */
  functions: { name: string; startLine: number; endLine: number }[];
  /** Other files the context of `target` must include. */
  target: string;
  context: string[];
  /** The names the new test files give their tests, as the language allows. */
  names: { holds: string; broken: string; neverStarts: string; hangs: string };
  /** New test files, written into the copy only. */
  tests: {
    /** Two tests named "holds" and "broken": the first passes, the second expects wrongly. */
    assertion: string;
    /** A file with a syntax error. */
    syntaxError: string;
    /** One test, "never starts", whose setup throws. */
    setupError: string;
    /** A test that loops for ever. */
    loop: string;
    /**
     * One test, named `hangs`, that waits for ever under a time limit of its own, below a
     * second. Left out for a runner that has no such limit.
     */
    hang?: string;
    /** Tests of `target` that check its results closely, and one that hardly checks at all. */
    strong: string;
    weak: string;
  };
  /** A change to sourceFile that makes the strong tests fail. */
  edit: { find: string; replace: string };
}

export interface Harness {
  fixture: Fixture;
  /** A session on a fresh copy of the sample. */
  session(): Session;
}

const testPath = (fixture: Fixture, name: string) =>
  fixture.existingTestFile.replace(/[^/]+?(\.test\.[jt]s|\.py)$/, (_, ending: string) =>
    ending === '.py' ? `test_${name}.py` : `${name}${ending}`,
  );

function write(session: Session, path: string, content: string): string {
  writeFileSync(join(session.dir, path), content);
  return path;
}

/** A fingerprint of every file of the sample, leaving installed packages and caches aside. */
function fingerprint(folder: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (['node_modules', '__pycache__', '.pytest_cache'].includes(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else hash.update(path).update(readFileSync(path));
    }
  };
  walk(folder);
  return hash.digest('hex');
}

const byName = (report: TestRunReport) =>
  Object.fromEntries(report.tests.map((test) => [test.name, test.outcome]));

export interface Check<P> {
  name: string;
  run(plugin: P, harness: Harness): Promise<void>;
}

export const runnerChecks: Check<TestRunnerPlugin>[] = [
  {
    name: "reports each of the sample's tests, with stable ids",
    async run(plugin, { fixture, session }) {
      const first = await plugin.run(session());
      const second = await plugin.run(session());
      expect(first.status).toBe('completed');
      expect(first.loadErrors).toEqual([]);
      const outcomes = byName(first);
      expect(Object.keys(outcomes).sort()).toEqual(Object.keys(fixture.existingTests).sort());
      for (const [name, result] of Object.entries(fixture.existingTests)) {
        if (result !== 'flaky') expect(outcomes[name], name).toBe(result === 'pass' ? 'passed' : 'failed');
      }
      for (const test of first.tests) expect(test.file).toBe(fixture.existingTestFile);
      const ids = first.tests.map((test) => test.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(second.tests.map((test) => test.id)).toEqual(ids);
    },
  },
  {
    name: 'runs only the files asked for, and calls a failed expectation a failure',
    async run(plugin, { fixture, session }) {
      const on = session();
      const file = write(on, testPath(fixture, 'assertion'), fixture.tests.assertion);
      const report = await plugin.run(on, { files: [file] });
      expect(byName(report)).toEqual({ [fixture.names.holds]: 'passed', [fixture.names.broken]: 'failed' });
      const failure = report.tests.find((test) => test.name === fixture.names.broken)?.failure;
      expect(failure?.assertion).toBe(true);
      expect(failure?.message).toBeTruthy();
    },
  },
  {
    name: 'reports a file that cannot load as a load error, not as a failed test',
    async run(plugin, { fixture, session }) {
      const on = session();
      const file = write(on, testPath(fixture, 'syntax'), fixture.tests.syntaxError);
      const report = await plugin.run(on, { files: [file] });
      expect(report.loadErrors.map((error) => error.file)).toEqual([file]);
      expect(report.tests.filter((test) => test.outcome === 'failed')).toEqual([]);
    },
  },
  {
    name: 'reports a failure in setup as an error, not as a failed test',
    async run(plugin, { fixture, session }) {
      const on = session();
      const file = write(on, testPath(fixture, 'setup'), fixture.tests.setupError);
      const report = await plugin.run(on, { files: [file] });
      expect(byName(report)).toEqual({ [fixture.names.neverStarts]: 'error' });
    },
  },
  {
    name: 'reports one test over its own time limit as a timeout, not as a failed test',
    async run(plugin, { fixture, session }) {
      if (fixture.tests.hang === undefined) return; // this runner has no limit for one test
      const on = session();
      const file = write(on, testPath(fixture, 'hang'), fixture.tests.hang);
      const report = await plugin.run(on, { files: [file] });
      expect(byName(report)).toEqual({ [fixture.names.hangs]: 'timeout' });
    },
  },
  {
    name: 'reports a run over the time limit as a timeout',
    async run(plugin, { fixture, session }) {
      const on = session();
      const file = write(on, testPath(fixture, 'loop'), fixture.tests.loop);
      const report = await plugin.run(on, { files: [file], timeoutSeconds: 5 });
      expect(report.status).toBe('timeout');
      expect(report.tests).toEqual([]);
    },
  },
  {
    name: 'runs the source in the copy, as it is now',
    async run(plugin, { fixture, session }) {
      const on = session();
      const file = write(on, testPath(fixture, 'strong'), fixture.tests.strong);
      const before = await plugin.run(on, { files: [file] });
      expect(Object.values(byName(before))).not.toContain('failed');
      const source = join(on.dir, fixture.sourceFile);
      const text = readFileSync(source, 'utf8');
      expect(text).toContain(fixture.edit.find);
      writeFileSync(source, text.replace(fixture.edit.find, fixture.edit.replace));
      const after = await plugin.run(on, { files: [file] });
      expect(Object.values(byName(after))).toContain('failed');
    },
  },
  {
    name: 'reports which lines ran when asked for coverage',
    async run(plugin, { fixture, session }) {
      const on = session();
      const file = write(on, testPath(fixture, 'strong'), fixture.tests.strong);
      const report = await plugin.run(on, { files: [file], coverage: true });
      const lines = report.coverage?.[fixture.sourceFile];
      expect(lines, 'coverage of the source file').toBeDefined();
      const target = fixture.functions.find((f) => f.name === fixture.target)!;
      const inside = (line: number) => line > target.startLine && line < target.endLine;
      expect(lines!.covered.some(inside), 'a line of the tested function ran').toBe(true);
      expect(lines!.missed.length, 'lines of untested functions did not run').toBeGreaterThan(0);
      expect(lines!.covered.filter((line) => lines!.missed.includes(line))).toEqual([]);
    },
  },
  {
    name: 'never changes the repository',
    async run(plugin, { fixture, session }) {
      const before = fingerprint(fixture.repository);
      await plugin.run(session(), { coverage: true });
      expect(fingerprint(fixture.repository)).toBe(before);
    },
  },
];

const mutants = (report: MutationReport) => Object.values(report.files).flatMap((file) => file.mutants);

async function plant(
  plugin: LanguagePlugin,
  runner: TestRunnerPlugin,
  { fixture, session }: Harness,
  tests: string,
  limitPerFunction = 50,
) {
  const on = session();
  const file = write(on, testPath(fixture, 'planted'), tests);
  const found = await plugin.functions(on.dir, [fixture.sourceFile]);
  const target = found.find((f) => f.name === fixture.target)!;
  const before = readFileSync(join(on.dir, fixture.sourceFile), 'utf8');
  const report = await plugin.plantBugs(on, runner, {
    functions: [target],
    testFiles: [file],
    limitPerFunction,
  });
  expect(readFileSync(join(on.dir, fixture.sourceFile), 'utf8'), 'the copy is restored').toBe(before);
  const ids = (await runner.run(on, { files: [file] })).tests.map((test) => test.id);
  return { report, target, ids };
}

export function languageChecks(runner: TestRunnerPlugin): Check<LanguagePlugin>[] {
  return [
    {
      name: 'detects the sample project',
      async run(plugin, { fixture }) {
        expect(await plugin.detect(fixture.repository)).toEqual([{ ...fixture.project, path: '.' }]);
        expect(plugin.languages).toContain(fixture.project.language);
      },
    },
    {
      name: 'finds functions with their lines',
      async run(plugin, { fixture }) {
        const found = await plugin.functions(fixture.repository, [fixture.sourceFile]);
        const simple = ({ name, startLine, endLine }: SourceFunction) => ({ name, startLine, endLine });
        expect(found.map(simple)).toEqual(expect.arrayContaining(fixture.functions));
        for (const f of found) expect(f.file).toBe(fixture.sourceFile);
        expect(new Set(found.map((f) => f.name)).size).toBe(found.length);
      },
    },
    {
      name: 'gathers what a function imports and the tests that use it',
      async run(plugin, { fixture }) {
        const found = await plugin.functions(fixture.repository, [fixture.sourceFile]);
        const context = await plugin.context(fixture.repository, found.find((f) => f.name === fixture.target)!);
        expect(context).toEqual(expect.arrayContaining(fixture.context));
        expect(context).not.toContain(fixture.sourceFile);
      },
    },
    {
      name: 'names a new test file that does not touch an existing one',
      async run(plugin, { session, fixture }) {
        const on = session();
        const first = await plugin.testFile(on.dir, fixture.sourceFile);
        expect(first).toMatch(/evidry/);
        expect(existsSync(join(on.dir, first))).toBe(false);
        write(on, first, 'taken');
        const second = await plugin.testFile(on.dir, fixture.sourceFile);
        expect(second).not.toBe(first);
        expect(existsSync(join(on.dir, second))).toBe(false);
      },
    },
    {
      name: 'plants bugs inside the function and says which tests caught them',
      async run(plugin, harness) {
        const { report, target, ids } = await plant(plugin, runner, harness, harness.fixture.tests.strong);
        expect(Object.keys(report.files)).toEqual([harness.fixture.sourceFile]);
        const all = mutants(report);
        expect(all.length).toBeGreaterThan(0);
        expect(new Set(all.map((m) => m.id)).size).toBe(all.length);
        for (const mutant of all) {
          expect(mutant.location.start.line).toBeGreaterThanOrEqual(target.startLine);
          expect(mutant.location.end.line).toBeLessThanOrEqual(target.endLine);
          if (mutant.status === 'Killed') {
            expect(mutant.killedBy?.length, 'a caught bug names who caught it').toBeGreaterThan(0);
          } else {
            expect(mutant.killedBy ?? []).toEqual([]);
          }
          for (const id of mutant.killedBy ?? []) expect(ids).toContain(id);
        }
        expect(all.some((m) => m.status === 'Killed')).toBe(true);
      },
    },
    {
      name: 'credits a weak test with fewer bugs than a strong one',
      async run(plugin, harness) {
        const caught = async (tests: string) =>
          mutants((await plant(plugin, runner, harness, tests)).report).filter((m) => m.status === 'Killed')
            .length;
        expect(await caught(harness.fixture.tests.weak)).toBeLessThan(await caught(harness.fixture.tests.strong));
      },
    },
    {
      name: 'keeps to the limit of bugs per function',
      async run(plugin, harness) {
        const { report } = await plant(plugin, runner, harness, harness.fixture.tests.strong, 1);
        expect(mutants(report)).toHaveLength(1);
      },
    },
    {
      name: 'never changes the repository while planting',
      async run(plugin, harness) {
        const before = fingerprint(harness.fixture.repository);
        await plant(plugin, runner, harness, harness.fixture.tests.strong);
        expect(fingerprint(harness.fixture.repository)).toBe(before);
      },
    },
  ];
}
