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
  TestRunnerPlugin,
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
  };
  writeFileSync(join(folder, 'plan.json'), JSON.stringify(plan, null, 2));
  writeFileSync(join(folder, 'vitest.config.ts'), vitestConfig(session.dir, request.testFiles));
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

export async function plantWithStryker(
  session: Session,
  runner: TestRunnerPlugin,
  request: PlantRequest,
): Promise<MutationReport> {
  if (session.project.test_runner !== 'vitest') {
    throw new RunnerError('Planting bugs in Jest projects is not available yet.');
  }
  if (request.functions.length === 0) return { files: {} };

  // Stryker stops when a test fails before any bug is planted, so look first, and name the test.
  const baseline = await runner.run(session, { files: request.testFiles });
  const bad = baseline.tests.filter((test) => test.outcome !== 'passed' && test.outcome !== 'skipped');
  if (baseline.status !== 'completed' || baseline.loadErrors.length || bad.length) {
    const why = baseline.loadErrors[0]?.message ?? bad[0]?.id ?? `the run ended with status ${baseline.status}`;
    throw new RunnerError(`Bugs cannot be planted while these tests do not pass: ${why}`);
  }
  const ids = new Map(baseline.tests.map((test) => [normal(test.file, test.name), test.id]));

  await attach(session);
  prepare(session, request);
  const result = await session.run({
    command: session.node,
    args: [`${FOLDER}/run.mjs`, 'run', `${FOLDER}/config.mjs`],
    env: { FORCE_COLOR: '0' },
    timeoutSeconds: request.timeoutSeconds ?? 1800,
    outputs: [REPORT],
  });
  const reportFile = join(session.dir, REPORT);
  if (!existsSync(reportFile)) {
    const tail = (result.stdout + result.stderr).slice(-1500);
    throw new RunnerError(
      result.timedOut ? 'StrykerJS ran out of time.' : `StrykerJS gave no report. It said:\n${tail}`,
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
