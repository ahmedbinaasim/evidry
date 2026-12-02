// Finding Python projects, and reading Python source with the interpreter's own parser.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { RunnerError } from '../../runner/errors.js';
import { findPython } from '../session.js';
import type { Project } from '../types.js';

const run = promisify(execFile);
const script = (name: string) => fileURLToPath(new URL(`../../../runtime/python/${name}`, import.meta.url));

/**
 * Runs the reading script with the project's own Python, in isolated mode: it reads source and
 * nothing else, and cannot be influenced by the project's folders or settings.
 */
export async function inspect<T>(projectDir: string, command: string, ...args: string[]): Promise<T> {
  const python = findPython(projectDir, '.');
  try {
    const { stdout } = await run(python, ['-I', script('evidry_inspect.py'), command, projectDir, ...args], {
      // Not the project folder: Windows would look there for a program of that name first.
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return JSON.parse(stdout) as T;
  } catch (error) {
    const { stderr, code } = error as { stderr?: string; code?: string };
    if (code === 'ENOENT') {
      throw new RunnerError(
        `Reading Python source needs Python 3.11 or newer on this machine, and "${python}" was not found.`,
      );
    }
    throw new RunnerError(`Python could not read the source: ${(stderr ?? (error as Error).message).slice(-800)}`);
  }
}

const SKIP = new Set(['node_modules', '.git', '.claude', '__pycache__', 'dist', 'build', 'site-packages']);

const read = (path: string) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

/** Whether the folder holds a Python project that uses pytest. */
function usesPytest(dir: string, names: string[]): boolean {
  const manifests = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'uv.lock', 'poetry.lock', 'Pipfile'];
  if (!names.some((name) => manifests.includes(name)) && !names.includes('pytest.ini')) return false;
  if (names.includes('pytest.ini') || names.includes('conftest.py')) return true;
  if (/pytest/i.test(manifests.filter((name) => names.includes(name)).map((name) => read(join(dir, name))).join('\n'))) {
    return true;
  }
  return names.some((name) => /^test_.*\.py$|_test\.py$/.test(name)) || ['tests', 'test'].some((d) => names.includes(d));
}

/** Every folder with a Python manifest that points to pytest. */
export function findProjects(repository: string): Project[] {
  const found: Project[] = [];
  const walk = (folder: string, depth: number) => {
    const dir = join(repository, folder);
    const entries = readdirSync(dir, { withFileTypes: true });
    if (!existsSync(join(dir, 'pyvenv.cfg')) && usesPytest(dir, entries.map((entry) => entry.name))) {
      found.push({ path: folder || '.', language: 'python', test_runner: 'pytest' });
    }
    if (depth === 0) return;
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && !SKIP.has(entry.name) && !entry.name.startsWith('.') && !existsSync(join(dir, entry.name, 'pyvenv.cfg'))) {
        walk(folder ? `${folder}/${entry.name}` : entry.name, depth - 1);
      }
    }
  };
  walk('', 4);
  return found;
}
