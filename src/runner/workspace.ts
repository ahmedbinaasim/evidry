// The temporary copy of a repository that tests run in (spec section 11).
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { RunnerError } from './errors.js';
import { excluder } from './exclude.js';

export interface Workspace {
  /** The copy of the repository. */
  dir: string;
  /** An empty home and temporary folder for the tests, outside the copy. */
  home: string;
  temp: string;
  /** Links that were left out because they lead outside the repository or to excluded files. */
  skipped: string[];
  dispose(): void;
}

export interface WorkspaceOptions {
  exclude: readonly string[];
  /** Without a container, installed packages are reused by linking them into the copy. */
  linkModules: boolean;
}

const NEVER = new Set(['.git', '.claude', '__pycache__', '.pytest_cache']);
// Dot entries in node_modules are mostly caches that tools write to; only these are needed.
const NEEDED_DOT_ENTRIES = new Set(['.bin', '.pnpm', '.package-lock.json', '.modules.yaml', '.evidry']);
const windows = process.platform === 'win32';

const slashes = (path: string) => path.split(sep).join('/');

/** True when `path` is `root` or below it. */
export function isInside(root: string, path: string): boolean {
  const from = relative(root, path);
  return from === '' || (!isAbsolute(from) && from !== '..' && !from.startsWith(`..${sep}`));
}

export function createWorkspace(repository: string, options: WorkspaceOptions): Workspace {
  const root = realpathSync.native(repository);
  // realpath: macOS and Windows temporary folders are often reached through an alias.
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'evidry-')));
  const dir = join(base, 'copy');
  const home = join(base, 'home');
  const temp = join(base, 'tmp');
  for (const folder of [dir, home, temp]) mkdirSync(folder);

  const excluded = excluder(options.exclude);
  const links: string[] = [];
  const skipped: string[] = [];

  const link = (target: string, at: string) => {
    // A junction needs no special rights on Windows; links to files do, so those are copied.
    symlinkSync(!windows && isInside(dir, target) ? relative(dirname(at), target) : target, at, windows ? 'junction' : undefined);
    links.push(at);
  };

  /** A link in the repository: point it at the copy, or leave it out. */
  const repositoryLink = (from: string, to: string) => {
    const path = slashes(relative(root, from));
    let target: string;
    try {
      target = realpathSync.native(from);
    } catch {
      return void skipped.push(path);
    }
    if (!isInside(root, target) || excluded(slashes(relative(root, target)))) {
      return void skipped.push(path);
    }
    if (statSync(target).isDirectory()) link(join(dir, relative(root, target)), to);
    else copyFileSync(target, to);
  };

  /**
   * node_modules becomes a real folder holding links to each installed package, so that tool
   * caches stay in the copy. A package that lives in the repository itself (a workspace) is
   * pointed at the copy, or tests would import the original.
   */
  const modules = (from: string, to: string) => {
    mkdirSync(to);
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const source = join(from, entry.name);
      const target = join(to, entry.name);
      if (entry.name.startsWith('.') && !NEEDED_DOT_ENTRIES.has(entry.name)) continue;
      if (entry.name.startsWith('@') && entry.isDirectory()) {
        modules(source, target);
        continue;
      }
      if (entry.isSymbolicLink()) {
        // The real path: a link may have been written through an alias of the repository.
        let real: string;
        try {
          real = realpathSync.native(source);
        } catch {
          continue; // leads nowhere
        }
        const inRepository = isInside(root, real) && !slashes(relative(root, real)).split('/').includes('node_modules');
        if (inRepository) link(join(dir, relative(root, real)), target);
        else if (statSync(real).isDirectory()) link(real, target);
        else copyFileSync(real, target);
      } else if (entry.isDirectory()) {
        link(source, target);
      } else {
        copyFileSync(source, target);
      }
    }
  };

  const copy = (from: string, to: string) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const source = join(from, entry.name);
      const target = join(to, entry.name);
      const path = slashes(relative(root, source));
      if (NEVER.has(entry.name) || path === 'evidry/local' || excluded(path)) continue;
      if (entry.name === 'node_modules') {
        if (options.linkModules && entry.isDirectory()) modules(source, target);
      } else if (entry.isSymbolicLink()) {
        repositoryLink(source, target);
      } else if (entry.isDirectory()) {
        // A virtual environment is installed software, not source.
        if (existsSync(join(source, 'pyvenv.cfg'))) continue;
        mkdirSync(target);
        copy(source, target);
      } else if (entry.isFile()) {
        copyFileSync(source, target, constants.COPYFILE_FICLONE);
      }
    }
  };

  const dispose = () => {
    // Links first, so removing the copy can never reach through one into the repository.
    for (const at of links.splice(0)) {
      try {
        if (lstatSync(at).isSymbolicLink()) unlinkSync(at);
      } catch {
        // a test already removed it
      }
    }
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    copy(root, dir);
  } catch (error) {
    dispose();
    throw error;
  }
  return { dir, home, temp, skipped, dispose };
}

/**
 * Writes a finished test file back into the repository. It only ever creates: a file that
 * exists, whoever wrote it, is never changed (spec section 4).
 */
export function addNewFile(repository: string, path: string, content: string): void {
  const root = realpathSync.native(repository);
  const target = resolve(root, path);
  if (isAbsolute(path) || target === root || !isInside(root, target)) {
    throw new RunnerError(`${path} is not a path inside the repository.`);
  }
  // The closest folder that exists must still be inside once links are followed.
  let parent = dirname(target);
  while (!existsSync(parent)) parent = dirname(parent);
  if (!isInside(root, realpathSync.native(parent))) {
    throw new RunnerError(`${path} leads outside the repository.`);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, { flag: 'wx' });
}
