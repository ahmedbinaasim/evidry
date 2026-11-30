// T06 throwaway: build the image for fixture/ and check what spec section 11 needs of it.
//   node research/t06/run.mjs          needs Docker (Linux containers)
//   node research/t06/run.mjs --plan   only prints the Dockerfile; no Docker needed
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, copyRepo, docker, plan, run } from './evimage.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, 'fixture');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `evidry-${name}-`));

if (process.argv.includes('--plan')) {
  const p = plan(fixture);
  console.log(p.projects, `\n${p.tag}\n\n${p.dockerfile}`);
  process.exit(0);
}

const info = docker(['info', '--format', '{{.OSType}} {{.Architecture}} {{.ServerVersion}}']);
if (info.code !== 0 || !info.out.includes('linux ')) {
  console.error(`Docker with Linux containers is not available:\n${info.out}`);
  process.exit(2);
}

const checks = [];
const measures = {};
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(-2000) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n${String(detail).slice(-2000)}`}`);
};

/** A fresh copy of the fixture, optionally changed. Stands for Evidry's temporary copy. */
function copy(change = () => {}) {
  const dir = tmp('copy');
  copyRepo(fixture, dir);
  change(dir);
  return dir;
}
const edit = (dir, file, from, to) => {
  const f = path.join(dir, file);
  const text = fs.readFileSync(f, 'utf8');
  if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`);
  fs.writeFileSync(f, text.replace(from, to));
};
const digest = (dir) => {
  const hash = createHash('sha256');
  for (const f of fs.readdirSync(dir, { recursive: true }).sort()) {
    const full = path.join(dir, f);
    if (!f.includes('node_modules') && fs.statSync(full).isFile()) hash.update(f).update(fs.readFileSync(full));
  }
  return hash.digest('hex');
};

// A repository as a user has it, with secrets that must not reach the container.
const repo = tmp('repo');
fs.cpSync(fixture, repo, { recursive: true, filter: (s) => path.basename(s) !== 'node_modules' });
for (const f of ['.env', 'api/.env.local', 'server.key']) fs.writeFileSync(path.join(repo, f), 'SECRET=t06-secret\n');
process.env.ANTHROPIC_API_KEY = 'sk-fake-t06-host-variable';
const before = digest(repo);
const work = tmp('work');
copyRepo(repo, work);

const planned = plan(repo);
const first = build(planned);
check('image builds from the lock files', first.ok, first.log);
if (!first.ok) finish();
measures.buildSeconds = first.ms / 1000;
measures.imageMB = Math.round(Number(docker(['image', 'inspect', '--format', '{{.Size}}', planned.tag]).out) / 1e6);
check('an unchanged repository reuses the image', build(plan(repo)).reused);
check('a source change keeps the same image', plan(copy((d) => edit(d, 'web/src/cart.ts', 'a + b', 'a - b'))).tag === planned.tag);
check('a lock file change gives a new image', plan(copy((d) => edit(d, 'worker/requirements.txt', '# via pytest', '# via  pytest'))).tag !== planned.tag);

const tag = planned.tag;
// A changed lock file with Docker's layer cache still warm.
measures.rebuildAfterLockChangeSeconds =
  build(plan(copy((d) => edit(d, 'worker/requirements.txt', '# via pytest', '# via  pytest')))).ms / 1000;
const results = tmp('results');
const py = (name) => `/opt/evidry/venv/${name}/bin/python`;
const suites = {
  web: { cwd: 'web', cmd: ['npx', '--no-install', 'vitest', 'run'] },
  api: { cwd: 'api', cmd: [py('api'), '-m', 'pytest', '-q'] },
  worker: { cwd: 'worker', cmd: [py('worker'), '-m', 'pytest', '-q'] },
  billing: { cwd: 'billing', cmd: [py('billing'), '-m', 'pytest', '-q'] },
};
const test = (name, dir, extra = []) => run(tag, dir, { ...suites[name], cmd: [...suites[name].cmd, ...extra] });

for (const name of Object.keys(suites)) {
  const r = test(name, work);
  check(`${name}: tests pass with no network`, r.code === 0 && /passed/.test(r.out), r.out);
  measures[`${name}TestSeconds`] = r.ms / 1000;
}
for (const [name, version] of [['api', '3.13'], ['worker', '3.11'], ['billing', '3.12']]) {
  const r = run(tag, work, { cmd: [py(name), '--version'] });
  check(`${name}: runs Python ${version}`, r.out.includes(`Python ${version}.`), r.out);
}

// Coverage and result files, written inside the container and fetched afterwards.
{
  const r = run(tag, work, {
    ...suites.web,
    cmd: [...suites.web.cmd, '--coverage.enabled', '--coverage.reporter=json-summary', '--reporter=default',
      '--reporter=json', '--outputFile=results.json'],
    outputs: ['web/results.json', 'web/coverage/coverage-summary.json'],
    into: results,
  });
  check('web: coverage and results fetched', r.code === 0 && Object.values(r.fetched).every(Boolean), r.out);
  for (const [name, source] of [['api', 'api'], ['worker', 'worker'], ['billing', 'billing']]) {
    const p = run(tag, work, {
      ...suites[name],
      cmd: [...suites[name].cmd, `--cov=${source}`, '--cov-report=json:coverage.json', '--junitxml=junit.xml'],
      outputs: [`${name}/coverage.json`, `${name}/junit.xml`],
      into: tmp(name),
    });
    const files = p.fetched[`${name}/coverage.json`];
    const percent = files ? JSON.parse(fs.readFileSync(files, 'utf8')).totals.percent_covered : 0;
    check(`${name}: coverage and results fetched`, p.code === 0 && percent > 50, `${percent}\n${p.out}`);
  }
}

// The copy is what runs: each planted change must be caught.
for (const [name, label, change] of [
  ['web', 'changed TypeScript source', (d) => edit(d, 'web/src/cart.ts', 'Math.min(discount, sum)', 'discount')],
  ['web', 'changed workspace package', (d) => edit(d, 'packages/money/index.js', 'toFixed(2)', 'toFixed(3)')],
  ['api', 'changed src-layout source', (d) => edit(d, 'api/src/api/pricing.py', 'line.price * line.quantity', 'line.price + line.quantity')],
  ['worker', 'changed requirements-project source', (d) => edit(d, 'worker/worker.py', 'str(escape(name))', 'name')],
  ['billing', 'changed poetry-project source', (d) => edit(d, 'billing/billing/__init__.py', 'rate > 0', 'rate > -5')],
]) {
  const r = test(name, copy(change));
  check(`${name}: ${label} is what runs`, r.code === 1, `exit ${r.code}\n${r.out}`);
}

// The image holds no source of its own: a deleted file is gone, an added one is seen.
{
  const gone = test('api', copy((d) => fs.rmSync(path.join(d, 'api/src/api/pricing.py'))));
  check('api: a deleted source file is gone', gone.code === 2 && gone.out.includes("No module named 'api.pricing'"), gone.out);
  const added = test('api', copy((d) => {
    fs.writeFileSync(path.join(d, 'api/src/api/extra.py'), 'VALUE = 7\n');
    fs.writeFileSync(path.join(d, 'api/tests/test_extra.py'), 'from api.extra import VALUE\n\n\ndef test_extra():\n    assert VALUE == 7\n');
  }));
  check('api: a file added after the build is seen', added.code === 0 && added.out.includes('2 passed'), added.out);
}

// Protections.
{
  const probe = `
    const net = async (url) => fetch(url, { signal: AbortSignal.timeout(5000) }).then(() => 'reached', (e) => e.cause?.code ?? e.name);
    const fs = require('node:fs'), http = require('node:http');
    const server = http.createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1', async () => {
      const out = {
        byAddress: await net('https://1.1.1.1'),
        byName: await net('https://registry.npmjs.org'),
        loopback: await net('http://127.0.0.1:' + server.address().port),
        uid: process.getuid(),
        env: Object.keys(process.env).sort(),
        secrets: fs.readdirSync('/work', { recursive: true }).filter((f) => !f.includes('node_modules') && /(^|\\/)\\.env|\\.key$/.test(f)),
        writable: (fs.writeFileSync('/work/api/src/api/written-by-test', 'x'), fs.writeFileSync('/work/new-file', 'x'), true),
      };
      console.log(JSON.stringify(out));
      server.close();
    });`;
  const r = run(tag, work, { cmd: ['node', '-e', probe] });
  const seen = r.code === 0 ? JSON.parse(r.out.trim().split('\n').pop()) : {};
  measures.container = seen;
  check('no network by address', r.code === 0 && seen.byAddress !== 'reached', r.out);
  check('no network by name', r.code === 0 && seen.byName !== 'reached', r.out);
  check('loopback still works', seen.loopback === 'reached', r.out);
  check('tests do not run as root', seen.uid > 0, r.out);
  check('tests can write in the copy', seen.writable, r.out);
  check('no .env or key file inside', seen.secrets?.length === 0, r.out);
  check('no host variable inside', r.code === 0 && !seen.env.includes('ANTHROPIC_API_KEY'), r.out);
  const python = run(tag, work, {
    cmd: [py('api'), '-c', 'import socket; socket.create_connection(("1.1.1.1", 443), 5)'],
  });
  check('no network from Python', python.code !== 0 && /unreachable|Errno/.test(python.out), python.out);
  const found = docker(['run', '--rm', '--network', 'none', '--entrypoint', 'sh', tag, '-c',
    'find /work /opt/evidry -name ".env*" -o -name server.key | grep -v node_modules; grep -rl t06-secret /work /opt/evidry; true']);
  check('no secret baked into the image', found.out.trim() === '', found.out);
  check('nothing written back to the repository', digest(repo) === before);
}

// Limits.
{
  const memory = run(tag, work, { cmd: [py('api'), '-c', 'x = b"x" * (600 * 1024 * 1024); print("survived")'], memoryMb: 256 });
  check('memory limit kills the run', memory.code === 137 && !memory.out.includes('survived'), JSON.stringify(memory));
  measures.memory = { code: memory.code, oomKilled: memory.oomKilled };
  const slow = run(tag, work, {
    cmd: ['sh', '-c', 'sleep 300 & setsid sleep 300 & sleep 300'], timeoutMs: 5000,
  });
  const left = docker(['ps', '--all', '--quiet', '--no-trunc']).out;
  check('time limit leaves no container behind', slow.timedOut && !slow.running && !left.includes(slow.id), JSON.stringify(slow));
}

// Cost of one run.
{
  const times = [1, 2, 3, 4, 5].map(() => run(tag, work, { cmd: ['true'] }).ms);
  measures.emptyRunMs = times.sort((a, b) => a - b)[2];
}

// Repositories that must fail, and say why.
for (const [name, change, expected] of [
  ['no lock file', (d) => fs.rmSync(path.join(d, 'api/uv.lock')), /No lock file for api/],
  ['unpinned requirements.txt', (d) => fs.writeFileSync(path.join(d, 'worker/requirements.txt'), 'pytest>=8\n'), /not a lock file/],
  ['stale package-lock.json', (d) => edit(d, 'web/package.json', '"esbuild": "0.28.2"', '"esbuild": "0.28.2", "left-pad": "1.3.0"'), /npm ci.*in sync|Missing: left-pad/is],
  ['stale uv.lock', (d) => edit(d, 'api/pyproject.toml', '"pydantic==2.14.4"', '"pydantic==2.14.4", "idna"'), /lockfile.*needs to be updated|--locked/is],
  ['stale poetry.lock', (d) => edit(d, 'billing/pyproject.toml', '"pyyaml (==6.0.4)"', '"pyyaml (==6.0.4)", "idna"'), /changed significantly|poetry lock/i],
  ['requirements frozen on Windows', (d) => fs.writeFileSync(path.join(d, 'worker/requirements.txt'), 'pytest==9.2.0\npywin32==312\n'), /pywin32/],
  ['package with no wheel (needs a compiler)', (d) => fs.writeFileSync(path.join(d, 'worker/requirements.txt'), '--no-binary psutil\npytest==9.2.0\npsutil==7.1.3\n'), /gcc|compiler/i],
]) {
  let message = '';
  let failed = false;
  try {
    const built = build(plan(copy(change)));
    failed = !built.ok;
    message = built.log;
  } catch (error) {
    failed = true;
    message = error.message;
  }
  const errors = message.split('\n').filter((l) => /error|missing|lock|pywin32|gcc/i.test(l)).slice(-8);
  (measures.failures ??= {})[name] = errors.map((l) => l.trim().slice(0, 300));
  check(`${name}: refused with a reason`, failed && expected.test(message), message);
}

finish();

function finish() {
  const [osType, arch, version] = info.out.trim().split(' ');
  const summary = {
    host: `${process.platform} ${os.arch()}, Node ${process.versions.node}`,
    docker: { osType, arch, version },
    passed: checks.filter((c) => c.ok).length,
    total: checks.length,
    checks,
    measures,
  };
  const out = path.join(here, 'results', `${process.platform}-${os.arch()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(summary, null, 2) + '\n');
  console.log(`\n${summary.passed} of ${summary.total} passed. ${out}\n${JSON.stringify(measures, null, 2)}`);
  process.exit(summary.passed === summary.total ? 0 : 1);
}
