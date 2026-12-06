// Which source files `unit <path>...` works on: the files and folders given, without tests,
// installed packages, Evidry's own files and what the settings exclude.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, posix, relative, resolve } from 'node:path';
import type { Project } from '../plugins/types.js';

const EXTENSIONS: Record<Project['language'], RegExp> = {
  typescript: /\.(?:ts|tsx|mts|cts)$/,
  javascript: /\.(?:js|jsx|mjs|cjs)$/,
  python: /\.py$/,
};
const SKIP_FOLDERS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '__pycache__', '.venv', 'venv', 'evidry', 'test', 'tests', '__tests__']);
const TEST_NAME = /(?:\.(?:test|spec|evidry)\.[a-z]+$|\.d\.ts$|^test_.*\.py$|_test\.py$|_evidry\.py$|^conftest\.py$|^__init__\.py$)/;

const slashes = (path: string) => path.replaceAll('\\', '/');

/** Files relative to the project folder. `paths` are relative to the repository. */
export function sourceFiles(
  repository: string,
  project: Project,
  paths: string[],
  excluded: (path: string) => boolean = () => false,
): string[] {
  const root = resolve(repository, project.path);
  const wanted = EXTENSIONS[project.language];
  const found = new Set<string>();
  const add = (full: string) => {
    const path = slashes(relative(root, full));
    const name = posix.basename(path);
    if (wanted.test(name) && !TEST_NAME.test(name) && !excluded(path)) found.add(path);
  };
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_FOLDERS.has(entry.name) && !entry.name.startsWith('.')) walk(full);
      } else if (entry.isFile()) add(full);
    }
  };
  for (const path of paths) {
    const full = resolve(repository, path);
    if (!existsSync(full)) continue;
    const toFull = relative(root, full);
    const holdsProject = !relative(full, root).startsWith('..');
    if (!holdsProject && (toFull === '..' || toFull.startsWith('..'))) continue;
    if (holdsProject) walk(root);
    else if (statSync(full).isDirectory()) walk(full);
    else add(full);
  }
  return [...found].sort();
}
