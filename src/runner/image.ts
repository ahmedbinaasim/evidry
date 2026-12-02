// One container image from a repository's lock files (spec section 11, method found in T06).
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import type { Settings } from '../settings.js';
import { RunnerError } from './errors.js';
import { createWorkspace } from './workspace.js';

const NODE_IMAGE = 'node:24.19.0-bookworm-slim';
const UV_IMAGE = 'ghcr.io/astral-sh/uv:0.13.10';
const POETRY = 'poetry==2.5.2';
export const STRYKER = '10.1.1';
const PYTEST_COV = 'pytest-cov==7.1.0';
const DEFAULT_PYTHON = '3.12';

type Project = Settings['projects'][number];

export interface ImagePlan {
  tag: string;
  dockerfile: string;
  /** The build context: manifests, lock files and the Python sources an install needs. */
  context: string;
  /** The Python interpreter inside the image for each Python project path. */
  python: Record<string, string>;
}

interface NpmInstall {
  dir: string;
  members: string[];
}

interface PythonInstall {
  dir: string;
  tool: 'uv' | 'poetry' | 'pip';
  version: string;
}

// A lone "." or leading "./" is dropped; a folder such as ".config" is not.
const clean = (path: string) =>
  posix.normalize(path.replaceAll('\\', '/')).replace(/^\.(\/|$)|\/$/g, '');
const joined = (...parts: string[]) => posix.join(...parts).replace(/^\.$/, '');
const shown = (dir: string) => dir || '.';

/** The folder and every folder above it, up to the top of the repository. */
function upwards(dir: string): string[] {
  const found = [dir];
  while (dir !== '') {
    dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    found.push(dir);
  }
  return found;
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
}

/** These names are written into the Dockerfile, so anything unusual is refused. */
function safePath(dir: string): string {
  if (!/^[\w.@/-]*$/.test(dir)) {
    throw new RunnerError(`The container build cannot handle the folder name "${dir}".`);
  }
  return dir;
}

function npmInstall(root: string, project: Project): NpmInstall {
  const at = clean(project.path);
  for (const dir of upwards(at)) {
    if (!existsSync(join(root, dir, 'package-lock.json'))) continue;
    const lock = JSON.parse(read(root, joined(dir, 'package-lock.json'))) as { packages?: object };
    // Keys outside node_modules are the top package, workspace members and local packages.
    const members = Object.keys(lock.packages ?? {}).filter((key) => key && !key.includes('node_modules'));
    if (dir === at || members.some((member) => joined(dir, member) === at)) {
      return { dir: safePath(dir), members: members.map(safePath) };
    }
  }
  throw new RunnerError(
    `No lock file covers ${shown(at)}. Run "npm install" and commit package-lock.json, or set image in evidry.yaml.`,
  );
}

function pythonInstall(root: string, project: Project): PythonInstall {
  const at = clean(project.path);
  const files = [
    ['uv.lock', 'uv'],
    ['poetry.lock', 'poetry'],
    ['requirements.txt', 'pip'],
  ] as const;
  for (const dir of upwards(at)) {
    const found = files.find(([file]) => existsSync(join(root, dir, file)));
    if (!found) continue;
    const [file, tool] = found;
    if (tool === 'pip') {
      const loose = read(root, joined(dir, file))
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line && !/^[#-]/.test(line) && !line.endsWith('\\') && !line.includes('=='));
      if (loose) {
        throw new RunnerError(`${joined(dir, file)} is not a lock file: "${loose}" has no exact version.`);
      }
    }
    const versionFile = upwards(dir).map((d) => joined(d, '.python-version')).find((f) => existsSync(join(root, f)));
    const version = versionFile ? read(root, versionFile).trim() : DEFAULT_PYTHON;
    if (!/^\d+(\.\d+){0,2}$/.test(version)) {
      throw new RunnerError(`${versionFile} does not hold a Python version number.`);
    }
    return { dir: safePath(dir), tool, version };
  }
  throw new RunnerError(
    `No lock file covers ${shown(at)}. Commit uv.lock, poetry.lock or a pinned requirements.txt, or set image in evidry.yaml.`,
  );
}

const unique = <T extends { dir: string }>(items: T[]) => [...new Map(items.map((i) => [i.dir, i])).values()];

/** Writes the build context. The tag changes only with manifests, lock files and this recipe. */
export function planImage(repository: string, settings: Settings): ImagePlan {
  const npm = unique(
    settings.projects.filter((p) => p.language !== 'python').map((p) => npmInstall(repository, p)),
  );
  const pythonProjects = settings.projects.filter((p) => p.language === 'python');
  const installs = pythonProjects.map((p) => pythonInstall(repository, p));

  const context = mkdtempSync(join(tmpdir(), 'evidry-build-'));
  // The same exclusions as the temporary copy, so no secret file can enter the image.
  const source = createWorkspace(repository, { exclude: settings.exclude, linkModules: false });
  const hash = createHash('sha256');
  const work = (dir: string) => posix.join('/work', dir);
  const lines = [
    `FROM ${NODE_IMAGE}`,
    // StrykerJS stops the processes it starts with `ps`, which the slim image does not have.
    'RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*',
    `COPY --from=${UV_IMAGE} /uv /usr/local/bin/uv`,
    'ENV UV_PYTHON_INSTALL_DIR=/opt/evidry/python UV_PYTHON_PREFERENCE=only-managed UV_LINK_MODE=copy',
    'RUN mkdir -p /work /opt/evidry/venv',
  ];
  const python: Record<string, string> = {};

  try {
    const add = (path: string, under: string) => {
      const target = join(context, under, path);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(source.dir, path), target);
    };
    const keyed = (path: string) => hash.update(path).update('\0').update(read(source.dir, path));

    npm.forEach(({ dir, members }, i) => {
      for (const file of ['package-lock.json', 'package.json', ...members.map((m) => `${m}/package.json`)]) {
        keyed(joined(dir, file));
        add(joined(dir, file), `npm${i}`);
      }
      lines.push(
        `COPY npm${i}/${dir ? `${dir}/` : ''} ${work(dir)}/`,
        `RUN cd ${work(dir)} && npm ci --no-audit --no-fund`,
        // Coverage matching the project's Vitest, attached without touching its manifests (T03).
        `RUN cd ${work(dir)} && if [ -f node_modules/vitest/package.json ] && [ ! -d node_modules/@vitest/coverage-v8 ]; then ` +
          `v=$(node -p "require('./node_modules/vitest/package.json').version") && ` +
          `npm install --no-audit --no-fund --legacy-peer-deps --prefix /opt/evidry/jscov${i} @vitest/coverage-v8@$v && ` +
          'mkdir -p node_modules/.evidry node_modules/@vitest && ' +
          `cp -R /opt/evidry/jscov${i}/node_modules node_modules/.evidry/ && ` +
          'ln -s ../.evidry/node_modules/@vitest/coverage-v8 node_modules/@vitest/coverage-v8; fi',
        // StrykerJS with the plugin for the project's test runner, for planting bugs.
        `RUN cd ${work(dir)} && for r in vitest jest; do if [ -f node_modules/$r/package.json ]; then ` +
          `npm install --no-audit --no-fund --legacy-peer-deps --ignore-scripts --prefix /opt/evidry/stryker-$r${i} ` +
          `@stryker-mutator/core@${STRYKER} @stryker-mutator/$r-runner@${STRYKER} && ` +
          'mkdir -p node_modules/.evidry/stryker && ' +
          `cp -R /opt/evidry/stryker-$r${i}/node_modules node_modules/.evidry/stryker/; fi; done`,
      );
    });

    if (installs.some((p) => p.tool === 'poetry')) {
      lines.push(
        `RUN uv venv /opt/evidry/poetry --python ${DEFAULT_PYTHON} && uv pip install --python /opt/evidry/poetry/bin/python ${POETRY}`,
      );
    }
    const venvName = (dir: string) => dir.replaceAll('/', '_') || 'root';
    for (const { dir, tool, version } of unique(installs)) {
      for (const file of ['pyproject.toml', 'uv.lock', 'poetry.lock', 'requirements.txt', '.python-version']) {
        if (existsSync(join(source.dir, dir, file))) keyed(joined(dir, file));
      }
      // An editable install needs the package source. It is deleted again below.
      const folder = `py_${venvName(dir)}`;
      cpSync(join(source.dir, dir), join(context, folder), { recursive: true, dereference: true });
      const venv = `/opt/evidry/venv/${venvName(dir)}`;
      const install = {
        uv: `UV_PROJECT_ENVIRONMENT=${venv} uv sync --locked --all-groups --all-extras --python ${version}`,
        pip: `uv venv ${venv} --python ${version} && uv pip install --python ${venv}/bin/python -r requirements.txt`,
        poetry:
          `uv venv ${venv} --python ${version} && VIRTUAL_ENV=${venv} PATH=${venv}/bin:$PATH ` +
          '/opt/evidry/poetry/bin/poetry install --no-interaction --all-groups --all-extras',
      }[tool];
      lines.push(
        `COPY ${folder}/ ${work(dir)}/`,
        `RUN cd ${work(dir)} && ${install} && uv pip install --python ${venv}/bin/python ${PYTEST_COV}`,
        `RUN find ${work(dir)} -type f -not -path '*/node_modules/*' -delete`,
      );
    }
    pythonProjects.forEach((project, i) => {
      python[project.path] = `/opt/evidry/venv/${venvName(installs[i]!.dir)}/bin/python`;
    });

    // Copied files arrive owned by root: hand them to an unprivileged user and drop root.
    // `timeout` ends a run even if Evidry itself dies and cannot.
    writeFileSync(
      join(context, 'evidry-run.sh'),
      '#!/bin/sh\nfind /work -not -user node -exec chown -h node:node {} +\n' +
        'export HOME=/home/node\n' +
        'exec timeout --signal=KILL "${EVIDRY_LIMIT:-3600}" setpriv --reuid=node --regid=node --init-groups "$@"\n',
    );
    lines.push(
      'COPY evidry-run.sh /usr/local/bin/evidry-run',
      'RUN chmod 755 /usr/local/bin/evidry-run && chown -R node:node /work',
      'WORKDIR /work',
      'ENTRYPOINT ["/usr/local/bin/evidry-run"]',
    );
    const dockerfile = `${lines.join('\n')}\n`;
    writeFileSync(join(context, 'Dockerfile'), dockerfile);
    const tag = `evidry:${hash.update(dockerfile).digest('hex').slice(0, 16)}`;
    return { tag, dockerfile, context, python };
  } catch (error) {
    rmSync(context, { recursive: true, force: true });
    throw error;
  } finally {
    source.dispose();
  }
}
