// T06 throwaway: one container image from a repository's lock files, and runs inside it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const NODE_IMAGE = 'node:24.19.0-bookworm-slim';
export const UV_IMAGE = 'ghcr.io/astral-sh/uv:0.13.10';
const POETRY = 'poetry==2.5.2';
const PYTEST_COV = 'pytest-cov==7.1.0';
const DEFAULT_PYTHON = '3.12';
const SKIP = new Set(['node_modules', '.git', '.venv', '__pycache__', 'dist', 'coverage']);
// Never copied into the build context or the temporary copy (spec 11).
const SECRET = (name) => name === '.env' || name.startsWith('.env.') || /\.(pem|key)$/.test(name);

const posix = (p) => p.split(path.sep).join('/');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

function walk(root, dir = '', found = []) {
  const entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
  found.push({ dir: posix(dir), files: entries.filter((e) => e.isFile()).map((e) => e.name) });
  for (const e of entries) {
    if (e.isDirectory() && !SKIP.has(e.name)) walk(root, path.join(dir, e.name), found);
  }
  return found;
}

/** Projects with lock files. Throws, naming the folder, when a project has none. */
export function detect(root) {
  const dirs = walk(root);
  const join = (...p) => posix(path.join(...p));
  const npm = [];
  const covered = new Set();
  for (const { dir, files } of dirs) {
    if (!files.includes('package-lock.json')) continue;
    const lock = JSON.parse(read(path.join(root, dir, 'package-lock.json')));
    // Keys outside node_modules are the root, workspace members and `file:` packages.
    const members = Object.keys(lock.packages ?? {}).filter((k) => !k.includes('node_modules'));
    for (const m of members) covered.add(join(dir, m));
    npm.push({ dir, members: members.filter(Boolean) });
  }
  const python = [];
  for (const { dir, files } of dirs) {
    const here = dir || '.';
    if (files.includes('package.json') && !covered.has(here)) {
      throw new Error(`No lock file for ${here}/package.json. Run "npm install" there and commit package-lock.json.`);
    }
    const tool = files.includes('uv.lock')
      ? 'uv'
      : files.includes('poetry.lock')
        ? 'poetry'
        : files.includes('requirements.txt')
          ? 'pip'
          : null;
    if (tool === 'pip') {
      const loose = read(path.join(root, dir, 'requirements.txt'))
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#') && !l.startsWith('-') && !l.endsWith('\\') && !l.includes('=='));
      if (loose.length) {
        throw new Error(`${here}/requirements.txt is not a lock file: "${loose[0]}" has no exact version.`);
      }
    }
    if (!tool) {
      if (files.includes('pyproject.toml')) {
        throw new Error(`No lock file for ${here}/pyproject.toml. Commit uv.lock, poetry.lock or a pinned requirements.txt.`);
      }
      continue;
    }
    const python_ = files.includes('.python-version')
      ? read(path.join(root, dir, '.python-version')).trim()
      : DEFAULT_PYTHON;
    python.push({ dir, tool, python: python_, name: dir.replace(/\//g, '_') || 'root' });
  }
  if (!npm.length && !python.length) throw new Error('No lock file found.');
  return { npm, python };
}

export function copyRepo(from, to) {
  fs.cpSync(from, to, {
    recursive: true,
    filter: (src) => !SKIP.has(path.basename(src)) && !SECRET(path.basename(src)),
  });
}

/** Writes the build context and Dockerfile. The tag changes only with manifests, lock files and this recipe. */
export function plan(root) {
  const projects = detect(root);
  const context = fs.mkdtempSync(path.join(os.tmpdir(), 'evidry-ctx-'));
  const hash = createHash('sha256');
  const keyed = (rel) => hash.update(rel).update('\0').update(read(path.join(root, rel)));
  const work = (dir) => (dir ? `/work/${dir}` : '/work');

  const lines = [
    `FROM ${NODE_IMAGE}`,
    `COPY --from=${UV_IMAGE} /uv /usr/local/bin/uv`,
    'ENV UV_PYTHON_INSTALL_DIR=/opt/evidry/python UV_PYTHON_PREFERENCE=only-managed UV_LINK_MODE=copy',
    'RUN mkdir -p /work /opt/evidry/venv',
  ];

  projects.npm.forEach(({ dir, members }, i) => {
    const manifests = ['package-lock.json', 'package.json', ...members.map((m) => `${m}/package.json`)];
    for (const m of manifests) {
      const rel = posix(path.join(dir, m));
      keyed(rel);
      const target = path.join(context, `npm${i}`, m);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, rel), target);
    }
    lines.push(`COPY npm${i}/ ${work(dir)}/`, `RUN cd ${work(dir)} && npm ci --no-audit --no-fund`);
    // Vitest coverage, matching the project's Vitest and attached without touching its manifests (T03).
    lines.push(
      `RUN cd ${work(dir)} && if [ -f node_modules/vitest/package.json ] && [ ! -d node_modules/@vitest/coverage-v8 ]; then ` +
        `v=$(node -p "require('./node_modules/vitest/package.json').version") && ` +
        `npm install --no-audit --no-fund --legacy-peer-deps --prefix /opt/evidry/jscov${i} @vitest/coverage-v8@$v && ` +
        `mkdir -p node_modules/.evidry node_modules/@vitest && cp -R /opt/evidry/jscov${i}/node_modules node_modules/.evidry/ && ` +
        `ln -s ../.evidry/node_modules/@vitest/coverage-v8 node_modules/@vitest/coverage-v8; fi`,
    );
  });

  if (projects.python.some((p) => p.tool === 'poetry')) {
    lines.push(
      `RUN uv venv /opt/evidry/poetry --python ${DEFAULT_PYTHON} && uv pip install --python /opt/evidry/poetry/bin/python ${POETRY}`,
    );
  }
  for (const { dir, tool, python, name } of projects.python) {
    const here = path.join(root, dir);
    for (const f of ['pyproject.toml', 'uv.lock', 'poetry.lock', 'requirements.txt', '.python-version']) {
      if (fs.existsSync(path.join(here, f))) keyed(posix(path.join(dir, f)));
    }
    // An editable install needs the package source. It is deleted again below and copied in at run time.
    copyRepo(here, path.join(context, `py_${name}`));
    const venv = `/opt/evidry/venv/${name}`;
    const install = {
      uv: `UV_PROJECT_ENVIRONMENT=${venv} uv sync --locked --all-groups --all-extras --python ${python}`,
      pip: `uv venv ${venv} --python ${python} && uv pip install --python ${venv}/bin/python -r requirements.txt`,
      poetry:
        `uv venv ${venv} --python ${python} && VIRTUAL_ENV=${venv} PATH=${venv}/bin:$PATH ` +
        '/opt/evidry/poetry/bin/poetry install --no-interaction --all-groups --all-extras',
    }[tool];
    lines.push(
      `COPY py_${name}/ ${work(dir)}/`,
      `RUN cd ${work(dir)} && ${install} && uv pip install --python ${venv}/bin/python ${PYTEST_COV}`,
      `RUN find ${work(dir)} -type f -not -path '*/node_modules/*' -delete`,
    );
  }

  // Source arrives root-owned from `docker cp`; hand it to the unprivileged user, then drop root.
  fs.writeFileSync(
    path.join(context, 'evidry-run.sh'),
    '#!/bin/sh\nfind /work -not -user node -exec chown -h node:node {} +\n' +
      'export HOME=/home/node\nexec setpriv --reuid=node --regid=node --init-groups "$@"\n',
  );
  lines.push(
    'COPY evidry-run.sh /usr/local/bin/evidry-run',
    'RUN chmod 755 /usr/local/bin/evidry-run && chown -R node:node /work',
    'WORKDIR /work',
    'ENTRYPOINT ["/usr/local/bin/evidry-run"]',
  );
  const dockerfile = lines.join('\n') + '\n';
  fs.writeFileSync(path.join(context, 'Dockerfile'), dockerfile);
  const tag = `evidry-t06:${hash.update(dockerfile).digest('hex').slice(0, 16)}`;
  return { projects, context, dockerfile, tag };
}

export function docker(args, opts = {}) {
  const r = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error?.code === 'ENOENT') return { code: 127, timedOut: false, out: 'docker: command not found' };
  if (r.error && r.error.code !== 'ETIMEDOUT') throw new Error(`docker ${args[0]}: ${r.error.message}`);
  return { code: r.status, timedOut: r.error?.code === 'ETIMEDOUT', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const must = (args) => {
  const r = docker(args);
  if (r.code !== 0) throw new Error(`docker ${args.join(' ')} failed:\n${r.out}`);
  return r.out;
};

export const imageExists = (tag) => docker(['image', 'inspect', tag]).code === 0;

/** Builds unless an image for these lock files already exists. Network is used only here. */
export function build(p, { noCache = false } = {}) {
  const started = Date.now();
  if (!noCache && imageExists(p.tag)) return { ok: true, reused: true, ms: Date.now() - started, log: '' };
  const r = docker(['build', '--progress=plain', ...(noCache ? ['--no-cache'] : []), '-t', p.tag, p.context]);
  return { ok: r.code === 0, reused: false, ms: Date.now() - started, log: r.out };
}

/** Runs one command on a temporary copy, with no network, then fetches the named files. */
export function run(tag, copy, { cwd = '', cmd, memoryMb = 2048, timeoutMs = 60_000, outputs = [], into }) {
  const started = Date.now();
  const id = must([
    'create', '--network', 'none', '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`,
    '--init', '--env', 'CI=true', '--workdir', cwd ? `/work/${cwd}` : '/work', tag, ...cmd,
  ]).trim().split('\n').pop();
  try {
    must(['cp', `${copy}${path.sep}.`, `${id}:/work`]);
    const r = docker(['start', '--attach', id], { timeout: timeoutMs });
    // Killing the client leaves the container running; the container itself has to be killed.
    if (r.timedOut) docker(['kill', id]);
    const state = JSON.parse(must(['inspect', '--format', '{{json .State}}', id]));
    const fetched = {};
    for (const file of outputs) {
      const target = path.join(into, path.basename(file));
      fetched[file] = docker(['cp', `${id}:/work/${file}`, target]).code === 0 ? target : null;
    }
    return {
      code: state.ExitCode, timedOut: r.timedOut, oomKilled: state.OOMKilled,
      running: state.Running, out: r.out, fetched, id, ms: Date.now() - started,
    };
  } finally {
    docker(['rm', '--force', id]);
  }
}
