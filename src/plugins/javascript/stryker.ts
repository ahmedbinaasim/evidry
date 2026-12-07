// Planting bugs with StrykerJS (spec sections 7 and 14), run from a copy of the project in the
// safe runner, and its report turned into the common format.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunnerError } from '../../runner/errors.js';
import { STRYKER } from '../../runner/image.js';
import type { Session } from '../session.js';
import { installCached, modulesWith } from '../tools.js';
import type {
  Mutant,
  MutationReport,
  PlantRequest,
  SourceFunction,
  TestResult,
  TestRunnerPlugin,
  TestRunReport,
} from '../types.js';

export { STRYKER } from '../../runner/image.js';
const FOLDER = '.evidry-stryker';
const REPORT = `${FOLDER}/report.json`;

const slashes = (path: string) => path.replaceAll('\\', '/');

/** Puts StrykerJS in the copy's node_modules. In a container the image already holds it. */
async function attach(session: Session): Promise<void> {
  if (session.contained) return;
  const runner = session.project.test_runner;
  const modules = modulesWith(session, runner);
  if (!modules) throw new RunnerError(`${runner} is not installed. Install the project dependencies first.`);
  const target = join(modules, '.evidry', 'stryker', 'node_modules');
  if (existsSync(target)) return;
  const installed = await installCached(`stryker-${runner}-${STRYKER}`, [
    `@stryker-mutator/core@${STRYKER}`,
    `@stryker-mutator/${runner}-runner@${STRYKER}`,
  ]);
  cpSync(installed, target, { recursive: true, verbatimSymlinks: true });
}

/** The project's own Vitest configuration, to build on. */
function baseConfig(dir: string): string | undefined {
  return ['vitest.config', 'vite.config']
    .flatMap((name) => ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `${name}.${ext}`))
    .find((file) => existsSync(join(dir, file)));
}

/** The project's configuration, with only the asked-for test files to run. */
function vitestConfig(dir: string, testFiles: string[]): string {
  const base = baseConfig(dir);
  const files = JSON.stringify(testFiles.map(slashes));
  return `import { defineConfig } from 'vitest/config';
${base ? `import base from '../${base.replace(/\.[cm]?[jt]s$/, '')}';` : 'const base = {};'}

export default defineConfig(async (env) => {
  const original = typeof base === 'function' ? await base(env) : await base;
  return { ...original, test: { ...original.test, include: ${files} } };
});
`;
}

function prepare(session: Session, request: PlantRequest): void {
  const folder = join(session.dir, FOLDER);
  mkdirSync(folder, { recursive: true });
  const runtime = new URL('../../../runtime/stryker/', import.meta.url);
  for (const name of readdirSync(runtime)) copyFileSync(fileURLToPath(new URL(name, runtime)), join(folder, name));

  const ranges = request.functions.map((f) => `${slashes(f.file)}:${f.startLine}-${f.endLine}`);
  const plan = {
    testRunner: session.project.test_runner,
    mutate: ranges,
    // Which tests ran each changed place, so every test is credited with what it catches.
    coverageAnalysis: 'perTest',
    // Run every test against every bug instead of stopping at the first that fails.
    disableBail: true,
    ignoreStatic: true,
    reporters: ['json'],
    jsonReporter: { fileName: REPORT },
    concurrency: 2,
    timeoutMS: 10_000,
    cleanTempDir: true,
    vitest: { configFile: `${FOLDER}/vitest.config.ts` },
    // The project's own Jest settings, with only the asked-for test files to run.
    jest: {
      projectType: 'custom',
      enableFindRelatedTests: false,
      config: { testMatch: request.testFiles.map((file) => `<rootDir>/${glob(slashes(file))}`), testRegex: [] },
    },
  };
  writeFileSync(join(folder, 'plan.json'), JSON.stringify(plan, null, 2));
  writeFileSync(join(folder, 'vitest.config.ts'), vitestConfig(session.dir, request.testFiles));
}

/** A file name as a pattern that matches only itself. */
const glob = (file: string) => file.replace(/[*?{}()[\]]/g, '\\$&');

const declared = /\b(it|test)(\s*\(\s*)(['"`])((?:\\.|(?!\3).)*)\3/g;

/** The test file with these tests, found by the title they are declared with, marked to be skipped. */
export function skipping(text: string, names: string[]): string {
  return text.replace(declared, (whole, word: string, open: string, quote: string, title: string) =>
    names.some((name) => name === title || name.endsWith(` ${title}`)) ? `${word}.skip${open}${quote}${title}${quote}` : whole,
  );
}

/**
 * StrykerJS stops when any test fails before a bug is planted. Tests that are known to fail, and any
 * that do now, are skipped in the copy; a file that still does not pass is left out. Returns the
 * files to run, with what each test is called, and how to put the copy back.
 */
async function quieten(session: Session, runner: TestRunnerPlugin, request: PlantRequest) {
  const originals = new Map<string, string>();
  const restore = () => {
    for (const [file, text] of originals) writeFileSync(join(session.dir, file), text);
  };
  const skip = (list: { file: string; name: string }[]) => {
    for (const file of new Set(list.map((t) => slashes(t.file)))) {
      const path = join(session.dir, file);
      if (!existsSync(path)) continue;
      const text = readFileSync(path, 'utf8');
      const next = skipping(text, list.filter((t) => slashes(t.file) === file).map((t) => t.name.replaceAll(' > ', ' ')));
      if (next === text) continue;
      if (!originals.has(file)) originals.set(file, text);
      writeFileSync(path, next);
    }
  };
  const unfit = (report: TestRunReport) => [
    ...report.tests.filter((test) => test.outcome !== 'passed' && test.outcome !== 'skipped'),
    ...report.loadErrors.map((error) => ({ ...error, name: '' })),
  ];

  skip(request.skip ?? []);
  let files = request.testFiles;
  let report = await runner.run(session, { files });
  if (report.status === 'completed' && unfit(report).length > 0) {
    skip(unfit(report).filter((t) => t.name));
    report = await runner.run(session, { files });
    const still = new Set(unfit(report).map((t) => t.file));
    if (still.size > 0) {
      files = files.filter((file) => !still.has(slashes(file)));
      if (files.length > 0) report = await runner.run(session, { files });
    }
  }
  if (report.status !== 'completed' || unfit(report).length > 0 || files.length === 0) {
    restore();
    const why = unfit(report)[0]?.file ?? (files.length === 0 ? 'none of the test files pass' : `the run ended with status ${report.status}`);
    throw new RunnerError(`Bugs cannot be planted while these tests do not pass: ${why}`);
  }
  return { files, tests: report.tests, restore };
}

interface StrykerMutant {
  id: string;
  mutatorName: string;
  replacement?: string;
  location: Mutant['location'];
  status: Mutant['status'];
  coveredBy?: string[];
  killedBy?: string[];
}

interface StrykerReport {
  files: Record<string, { mutants: StrykerMutant[] }>;
  testFiles?: Record<string, { tests: { id: string; name: string }[] }>;
  projectRoot?: string;
}

/** Vitest 5 joins the names of nested describe blocks with " > ", Vitest 4 and Jest with a space. */
const normal = (file: string, name: string) => `${slashes(file)}::${name.replaceAll(' > ', ' ')}`;

/** Keeps at most `limit` bugs per function, taking one kind of bug at a time in turn. */
function limited(mutants: Mutant[], limit: number): Mutant[] {
  const byKind = new Map<string, Mutant[]>();
  for (const mutant of mutants) byKind.set(mutant.mutatorName, [...(byKind.get(mutant.mutatorName) ?? []), mutant]);
  const kept: Mutant[] = [];
  while (kept.length < limit && [...byKind.values()].some((list) => list.length)) {
    for (const list of byKind.values()) if (list.length && kept.length < limit) kept.push(list.shift()!);
  }
  return kept;
}

// eslint-disable-next-line no-control-regex -- colour codes start with the escape character
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '');

/** The lines that say what went wrong, as one line: what is shown to the person is one line. */
function telling(output: string): string {
  const lines = output.split('\n').map((line) => line.trim()).filter(Boolean);
  const errors = lines.filter((line) => /\bERROR\b|Error\b/.test(line));
  return (errors.length ? errors.slice(0, 4) : lines.slice(-4)).join(' | ').slice(0, 1200) || 'nothing';
}

export async function plantWithStryker(
  session: Session,
  runner: TestRunnerPlugin,
  request: PlantRequest,
): Promise<MutationReport> {
  if (request.functions.length === 0) return { files: {} };

  // Jest's results name a test by its title alone; its id holds the whole name, as StrykerJS does.
  const jest = session.project.test_runner === 'jest';
  const whole = (test: TestResult) => (jest ? test.id.slice(test.file.length + 2) : test.name).replaceAll(' > ', ' ');
  const reportFile = join(session.dir, REPORT);

  let skip = request.skip ?? [];
  let ids: Map<string, string>;
  for (let attempt = 1; ; attempt++) {
    const quiet = await quieten(session, runner, { ...request, skip });
    ids = new Map(quiet.tests.map((test) => [normal(test.file, whole(test)), test.id]));
    let result;
    try {
      await attach(session);
      prepare(session, { ...request, testFiles: quiet.files });
      result = await session.run({
        command: session.node,
        args: [`${FOLDER}/run.mjs`, 'run', `${FOLDER}/config.mjs`],
        env: { FORCE_COLOR: '0' },
        timeoutSeconds: request.timeoutSeconds ?? 1800,
        outputs: [REPORT],
      });
    } finally {
      quiet.restore();
    }
    if (existsSync(reportFile)) break;

    // A flaky test can pass every time before and still fail in StrykerJS's own first run, which
    // names it. Skip those named and try again.
    const said = plain(result.stdout + result.stderr);
    const lines = new Set(said.split('\n').map((line) => line.trim().replaceAll(' > ', ' ')));
    const failed = said.includes('initial test run') ? quiet.tests.filter((t) => t.outcome === 'passed' && lines.has(whole(t))) : [];
    if (attempt < 3 && failed.length > 0) {
      skip = [...skip, ...failed.map((t) => ({ file: t.file, name: t.name }))];
      continue;
    }
    throw new RunnerError(
      result.timedOut
        ? 'StrykerJS ran out of time.'
        : result.outOfMemory
          ? 'StrykerJS ran out of memory.'
          : `StrykerJS gave no report. It said: ${telling(said)}`,
    );
  }
  const stryker = JSON.parse(readFileSync(reportFile, 'utf8')) as StrykerReport;

  // Stryker's own test ids, in the ids the test runner plugin uses.
  const own = new Map<string, string>();
  for (const [file, { tests }] of Object.entries(stryker.testFiles ?? {})) {
    for (const test of tests) {
      const relative = posix.isAbsolute(slashes(file)) && stryker.projectRoot
        ? posix.relative(slashes(stryker.projectRoot), slashes(file))
        : slashes(file);
      const id = ids.get(normal(relative, test.name));
      if (id) own.set(test.id, id);
    }
  }
  const translate = (list?: string[]) => (list ?? []).flatMap((id) => (own.has(id) ? [own.get(id)!] : []));

  const files: MutationReport['files'] = {};
  for (const [file, { mutants }] of Object.entries(stryker.files)) {
    const name = slashes(file);
    for (const target of request.functions.filter((f: SourceFunction) => f.file === name)) {
      const inside = mutants
        .filter((m) => m.location.start.line >= target.startLine && m.location.end.line <= target.endLine)
        .map((m): Mutant => ({
          id: m.id,
          mutatorName: m.mutatorName,
          replacement: m.replacement ?? '',
          location: m.location,
          status: m.status,
          coveredBy: translate(m.coveredBy),
          killedBy: translate(m.killedBy),
        }));
      (files[name] ??= { mutants: [] }).mutants.push(...limited(inside, request.limitPerFunction));
    }
  }
  return { files };
}
