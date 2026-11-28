// Throwaway experiment for T03. Never merge into main.
//
// For each case: build a small user project in a temporary directory, record its
// manifests, attach StrykerJS and coverage from outside, collect per-test results,
// check them against a mutant-by-mutant replay, and confirm the manifests are unchanged.
//
// Usage: node research/t03/run.mjs [substring-of-case-name ...]

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { files } from './fixtures.mjs';

const STRYKER = '10.1.1';
const PNPM = '10.34.1';
const WIN = process.platform === 'win32';
const outDir = path.resolve('research/t03/out');
fs.mkdirSync(outDir, { recursive: true });
// A space in the path on purpose.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'evidry t03 ')));

const VERSIONS = {
  vitest4: { runner: 'vitest', version: '4.1.12' },
  vitest5: { runner: 'vitest', version: '5.1.2' },
  jest29: { runner: 'jest', version: '29.7.0' },
  jest30: { runner: 'jest', version: '30.5.2' },
};

const cases = [];
for (const key of Object.keys(VERSIONS)) {
  for (const strategy of ['external', 'nested', 'nosave']) {
    cases.push({ key, strategy, layout: 'npm' });
  }
  cases.push({ key, strategy: 'nested', layout: 'pnpm' });
  cases.push({ key, strategy: 'nosave', layout: 'pnpm' });
}
cases.push({ key: 'jest30', strategy: 'nested', layout: 'npm', extra: 'docblock' });
cases.push({ key: 'jest29', strategy: 'nested', layout: 'npm', extra: 'docblock' });
cases.push({ key: 'vitest4', strategy: 'nested', layout: 'npm', extra: 'coverage-mismatch' });

const caseName = (c) => [c.key, c.layout, c.strategy, c.extra].filter(Boolean).join('-');

function run(command, args, cwd, timeout = 300_000) {
  const started = Date.now();
  // npm and npx are .cmd files on Windows and need a shell.
  const shell = WIN && (command === 'npm' || command === 'npx');
  const quoted = shell ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args;
  const r = spawnSync(command, quoted, {
    cwd,
    shell,
    timeout,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: '1', FORCE_COLOR: '0', COREPACK_ENABLE_STRICT: '0' },
  });
  return {
    code: r.status,
    timedOut: r.error?.code === 'ETIMEDOUT',
    error: r.error && r.error.code !== 'ETIMEDOUT' ? String(r.error) : undefined,
    ms: Date.now() - started,
    out: `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll(root, '<tmp>'),
  };
}

function must(command, args, cwd) {
  const r = run(command, args, cwd);
  if (r.code !== 0) throw new Error(`${command} ${args.join(' ')} failed (${r.code})\n${r.error ?? ''}${r.out.slice(-3000)}`);
  return r;
}

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

function toolPackages(c) {
  const { runner, version } = VERSIONS[c.key];
  const list = [`@stryker-mutator/core@${STRYKER}`, `@stryker-mutator/${runner}-runner@${STRYKER}`];
  if (runner === 'vitest') {
    list.push(`@vitest/coverage-v8@${c.extra === 'coverage-mismatch' ? '5.1.2' : version}`);
  }
  return list;
}

/** Evidry's own cache: the tools installed once, without the project's test runner. */
function toolCache(c) {
  const dir = path.join(root, 'cache', `${c.key}${c.extra === 'coverage-mismatch' ? '-mismatch' : ''}`);
  if (!fs.existsSync(path.join(dir, 'node_modules'))) {
    write(path.join(dir, 'package.json'), '{ "private": true }');
    must('npm', ['install', '--legacy-peer-deps', '--no-audit', '--no-fund', ...toolPackages(c)], dir);
  }
  return dir;
}

function createProject(c) {
  const { runner, version } = VERSIONS[c.key];
  const dir = path.join(root, caseName(c), 'project');
  for (const [name, text] of Object.entries(files(runner, c.extra))) write(path.join(dir, name), text);
  const pkg = {
    name: 'sample',
    version: '1.0.0',
    private: true,
    type: runner === 'vitest' ? 'module' : 'commonjs',
    scripts: { test: runner === 'vitest' ? 'vitest run' : 'jest' },
    devDependencies: { [runner]: version },
  };
  write(path.join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  if (c.layout === 'pnpm') {
    must('npx', ['-y', `pnpm@${PNPM}`, 'install', '--ignore-scripts'], dir);
  } else {
    // npm 10 (bundled with Node 22) crashes installing some of these samples, so set up with npm 11.
    must('npx', ['-y', 'npm@11', 'install', '--no-audit', '--no-fund'], dir);
  }
  return dir;
}

const MANIFESTS = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'npm-shrinkwrap.json', 'yarn.lock'];
const fingerprint = (dir) =>
  Object.fromEntries(
    MANIFESTS.map((name) => {
      const file = path.join(dir, name);
      return [name, fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12) : null];
    }),
  );

const listTopLevel = (dir) => fs.readdirSync(dir).sort();

/** Returns the directory whose node_modules holds the tools, or throws. */
function attach(c, project) {
  if (c.strategy === 'external') return toolCache(c);
  if (c.strategy === 'nested') {
    const home = path.join(project, 'node_modules', '.evidry');
    fs.cpSync(path.join(toolCache(c), 'node_modules'), path.join(home, 'node_modules'), {
      recursive: true,
      verbatimSymlinks: true,
    });
    return home;
  }
  must('npm', ['install', '--no-save', '--no-audit', '--no-fund', ...toolPackages(c)], project);
  return project;
}

const runnerBin = (c, project) => {
  const { runner } = VERSIONS[c.key];
  return runner === 'vitest'
    ? path.join(project, 'node_modules', 'vitest', 'vitest.mjs')
    : path.join(project, 'node_modules', 'jest', 'bin', 'jest.js');
};

/** Runs the project's own test runner and returns each test's status. */
function runTests(c, project) {
  const { runner } = VERSIONS[c.key];
  const report = path.join(project, 'node_modules', '.t03-results.json');
  fs.rmSync(report, { force: true });
  const args =
    runner === 'vitest'
      ? ['run', '--reporter=json', `--outputFile=${report}`]
      : ['--ci', '--json', `--outputFile=${report}`];
  const r = run(process.execPath, [runnerBin(c, project), ...args], project, 60_000);
  if (!fs.existsSync(report)) return { loadError: true, tests: {}, tail: r.out.slice(-2000) };
  const json = JSON.parse(fs.readFileSync(report, 'utf8'));
  const tests = {};
  let loadError = false;
  for (const file of json.testResults) {
    const rel = path.relative(project, file.name).replaceAll('\\', '/');
    if (file.status === 'failed' && file.assertionResults.every((a) => a.status !== 'failed')) loadError = true;
    for (const a of file.assertionResults) tests[`${rel} :: ${a.fullName}`] = a.status;
  }
  return { loadError, tests };
}

function coverage(c, project, home) {
  const { runner } = VERSIONS[c.key];
  const attempt = (label, extraArgs) => {
    const dir = path.join(project, 'node_modules', `.t03-coverage-${label}`);
    const args =
      runner === 'vitest'
        ? ['run', '--coverage.enabled', '--coverage.reporter=json-summary', `--coverage.reportsDirectory=${dir}`, '--coverage.include=src/**', ...extraArgs]
        : ['--ci', '--coverage', '--coverageReporters=json-summary', `--coverageDirectory=${dir}`, '--collectCoverageFrom=src/**', ...extraArgs];
    const r = run(process.execPath, [runnerBin(c, project), ...args], project, 60_000);
    const summary = path.join(dir, 'coverage-summary.json');
    if (!fs.existsSync(summary)) return { ok: false, code: r.code, tail: r.out.slice(-800) };
    const total = JSON.parse(fs.readFileSync(summary, 'utf8')).total;
    const mixedWarning = /mixed versions/i.test(r.out);
    // A report is written even when the run fails, so it alone proves nothing.
    return { ok: r.code === 0 && total.lines.covered > 0, code: r.code, tail: r.code === 0 ? undefined : r.out.replace(/\[[0-9;]*m/g, '').slice(0, 1500), mixedWarning, lines: total.lines, branches: total.branches, functions: total.functions };
  };
  if (runner === 'jest') return { builtin: attempt('builtin', []) };
  const provider = path.join(home, 'node_modules', '@vitest', 'coverage-v8', 'dist', 'index.js');
  const result = {
    // Does the project's vitest find the tool by name?
    byName: attempt('by-name', ['--coverage.provider=v8']),
    // Point vitest at the tool by absolute path.
    byPath: attempt('by-path', ['--coverage.provider=custom', `--coverage.customProviderModule=${provider}`]),
  };
  // Link only this package where vitest looks; its own dependencies resolve from its real place.
  const link = path.join(project, 'node_modules', '@vitest', 'coverage-v8');
  if (c.strategy === 'nested' && !fs.existsSync(link)) {
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(home, 'node_modules', '@vitest', 'coverage-v8'), link, 'junction');
    result.linked = attempt('linked', ['--coverage.provider=v8']);
    fs.rmSync(link, { recursive: true, force: true });
  }
  return result;
}

function stryker(c, project, home, coverageAnalysis = 'perTest', jestConfig = undefined) {
  const { runner } = VERSIONS[c.key];
  const dir = path.join(project, 'node_modules', '.t03-stryker');
  const reportFile = path.join(dir, 'mutation.json');
  const plugin = path.join(home, 'node_modules', '@stryker-mutator', `${runner}-runner`, 'dist', 'src', 'index.js');
  const config = {
    testRunner: runner,
    plugins: [plugin.replaceAll('\\', '/')],
    mutate: ['src/**/*.{js,ts}'],
    coverageAnalysis,
    disableBail: true,
    reporters: ['json', 'clear-text'],
    jsonReporter: { fileName: reportFile.replaceAll('\\', '/') },
    concurrency: 2,
    ...(runner === 'jest' ? { jest: { projectType: 'custom', ...(jestConfig ? { config: jestConfig } : {}) } } : {}),
  };
  const configFile = path.join(dir, 'stryker.config.json');
  write(configFile, JSON.stringify(config, null, 2));
  const bin = path.join(home, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js');
  const r = run(process.execPath, [bin, 'run', configFile], project);
  const plain = r.out.replace(/\[[0-9;]*m/g, '');
  // The cause is usually logged before the long stack trace.
  const at = plain.search(/ ERROR |StrykerError|Error: /);
  const result = { code: r.code, timedOut: r.timedOut, ms: r.ms, tail: plain.slice(Math.max(at, 0)).slice(0, 2500) };
  if (fs.existsSync(reportFile)) result.report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  return result;
}

/** Follows jest's own dependencies to the environment package, which pnpm does not hoist. */
function jestEnvironmentPath(project) {
  let from = fs.realpathSync(path.join(project, 'node_modules', 'jest', 'package.json'));
  for (const name of ['@jest/core', 'jest-config']) from = createRequire(from).resolve(name);
  return createRequire(from).resolve('jest-environment-node').replaceAll(path.sep, '/');
}

function summarise(report) {
  const names = new Map();
  for (const [file, { tests }] of Object.entries(report.testFiles ?? {})) {
    const rel = (path.isAbsolute(file) ? path.relative(report.projectRoot, file) : file).replaceAll('\\', '/');
    for (const t of tests) names.set(t.id, `${rel} :: ${t.name}`);
  }
  const mutants = [];
  for (const [file, { mutants: list, source }] of Object.entries(report.files)) {
    for (const m of list) {
      mutants.push({
        file: file.replaceAll('\\', '/'),
        id: m.id,
        mutator: m.mutatorName,
        replacement: m.replacement,
        location: m.location,
        source,
        status: m.status,
        static: m.static ?? false,
        coveredBy: (m.coveredBy ?? []).map((id) => names.get(id) ?? id).sort(),
        killedBy: (m.killedBy ?? []).map((id) => names.get(id) ?? id).sort(),
      });
    }
  }
  return { testNames: [...names.values()].sort(), mutants };
}

const offset = (text, { line, column }) => {
  const lines = text.split('\n');
  return lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;
};

/** Applies each mutant by hand and checks that the tests that fail are the ones Stryker named. */
function replay(c, project, mutants) {
  const differences = [];
  let checked = 0;
  // Stryker's test names are "describe name test name", like fullName from both runners.
  const normalise = (s) => s.replaceAll(' > ', ' ').replace(/\s+/g, ' ').trim();
  for (const m of mutants) {
    if (!['Killed', 'Survived', 'NoCoverage'].includes(m.status)) continue;
    const file = path.join(project, m.file);
    const original = fs.readFileSync(file, 'utf8');
    const text = m.source;
    const mutated = text.slice(0, offset(text, m.location.start)) + m.replacement + text.slice(offset(text, m.location.end));
    fs.writeFileSync(file, mutated);
    let result;
    try {
      result = runTests(c, project);
    } finally {
      fs.writeFileSync(file, original);
    }
    checked++;
    const failed = Object.entries(result.tests).filter(([, s]) => s === 'failed').map(([n]) => normalise(n)).sort();
    const named = m.killedBy.map(normalise).sort();
    const agrees = result.loadError ? m.status === 'Killed' : JSON.stringify(failed) === JSON.stringify(named);
    if (!agrees) {
      differences.push({ file: m.file, line: m.location.start.line, mutator: m.mutator, replacement: m.replacement, stryker: m.status, killedBy: named, replayFailed: failed, loadError: result.loadError });
    }
  }
  return { checked, differences };
}

const wanted = process.argv.slice(2);
const selected = wanted.length ? cases.filter((c) => wanted.some((w) => caseName(c).includes(w))) : cases;
const results = [];

for (const c of selected) {
  const name = caseName(c);
  const result = { name, ...c, platform: process.platform, node: process.version, npm: run('npm', ['--version'], root).out.trim() };
  console.log(`\n=== ${name}`);
  try {
    const project = createProject(c);
    const before = fingerprint(project);
    const filesBefore = listTopLevel(project);
    result.baseline = runTests(c, project);
    const home = attach(c, project);
    result.coverage = coverage(c, project, home);
    const s = stryker(c, project, home);
    result.stryker = { code: s.code, timedOut: s.timedOut, ms: s.ms };
    if (s.report) {
      Object.assign(result.stryker, summarise(s.report));
      result.stryker.counts = result.stryker.mutants.reduce((acc, m) => ((acc[m.status] = (acc[m.status] ?? 0) + 1), acc), {});
      if (c.strategy === 'nested') result.replay = replay(c, project, result.stryker.mutants);
      for (const m of result.stryker.mutants) delete m.source;
    } else {
      result.stryker.tail = s.tail;
      if (s.tail.includes('Missing coverage results')) {
        // Fallback: give up per-test coverage and run every test against every mutant.
        const off = stryker(c, project, home, 'off');
        result.fallback = { code: off.code, ms: off.ms };
        if (off.report) {
          const { mutants } = summarise(off.report);
          result.fallback.counts = mutants.reduce((acc, m) => ((acc[m.status] = (acc[m.status] ?? 0) + 1), acc), {});
          result.fallback.withKillers = mutants.filter((m) => m.killedBy.length > 0).length;
          result.fallback.withCoveredBy = mutants.filter((m) => m.coveredBy.length > 0).length;
          result.fallback.replay = replay(c, project, mutants);
        }
      }
      if (s.tail.includes("Cannot find module 'jest-environment-node'")) {
        // Fallback: name the project's own environment by absolute path.
        const testEnvironment = jestEnvironmentPath(project);
        const again = stryker(c, project, home, 'perTest', { testEnvironment });
        result.fallback = { code: again.code, ms: again.ms };
        if (again.report) {
          const { mutants } = summarise(again.report);
          result.fallback.counts = mutants.reduce((acc, m) => ((acc[m.status] = (acc[m.status] ?? 0) + 1), acc), {});
          result.fallback.replay = replay(c, project, mutants);
        } else {
          result.fallback.tail = again.tail;
        }
      }
    }
    const after = fingerprint(project);
    result.manifestsUnchanged = JSON.stringify(before) === JSON.stringify(after);
    if (!result.manifestsUnchanged) result.manifests = { before, after };
    result.newTopLevelEntries = listTopLevel(project).filter((e) => !filesBefore.includes(e));
    // Does the project still pass its own tests afterwards?
    result.afterwards = runTests(c, project);
  } catch (error) {
    result.error = String(error.stack ?? error).replaceAll(root, '<tmp>').slice(0, 4000);
  }
  results.push(result);
  console.log(line(result));
  if (result.error) console.log(result.error);
  if (result.stryker?.tail) console.log(result.stryker.tail);
  for (const [label, cov] of Object.entries(result.coverage ?? {})) if (!cov.ok) console.log(`coverage ${label}: ${cov.tail}`);
  for (const d of result.replay?.differences ?? []) console.log('replay differs', JSON.stringify(d));
  if (result.fallback) console.log('fallback:', JSON.stringify(result.fallback));
}

function line(r) {
  const cov = Object.entries(r.coverage ?? {}).map(([k, v]) => `${k}:${v.ok ? 'ok' : 'fail'}`).join(' ');
  const st = r.stryker
    ? r.stryker.counts
      ? Object.entries(r.stryker.counts).map(([k, v]) => `${k} ${v}`).join(', ')
      : `no report (exit ${r.stryker.code}${r.stryker.timedOut ? ', timed out' : ''})`
    : 'not run';
  const rp = r.replay ? `${r.replay.checked - r.replay.differences.length}/${r.replay.checked}` : '-';
  const man = r.manifestsUnchanged === undefined ? '-' : r.manifestsUnchanged ? 'unchanged' : 'CHANGED';
  return `| ${r.name} | ${st} | ${cov || '-'} | ${rp} | ${man} | ${r.stryker ? Math.round(r.stryker.ms / 1000) + 's' : '-'} |`;
}

const table = [
  `## ${process.platform}, Node ${process.version}`,
  '',
  '| Case | Stryker | Coverage | Replay agrees | Manifests | Stryker time |',
  '|---|---|---|---|---|---|',
  ...results.map(line),
  '',
].join('\n');

const stem = `${process.platform}-node${process.versions.node.split('.')[0]}`;
fs.writeFileSync(path.join(outDir, `${stem}.json`), JSON.stringify(results, null, 1));
fs.writeFileSync(path.join(outDir, `${stem}.md`), table);
console.log(`\n${table}`);
try {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
} catch (error) {
  console.log(`could not remove the temporary directory: ${error.code}`);
}
