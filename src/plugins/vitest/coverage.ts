// Vitest needs a coverage package of its own version. Without a container, Evidry installs it
// into its own cache and attaches it to the temporary copy only (found in T03).
import { exec } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { RunnerError } from '../../runner/errors.js';
import { isInside } from '../../runner/workspace.js';
import type { Session } from '../session.js';

export function cacheFolder(env = process.env): string {
  if (env.EVIDRY_CACHE) return env.EVIDRY_CACHE;
  if (process.platform === 'win32' && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'evidry', 'cache');
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'evidry');
}

/** The closest node_modules, from the project up to the top of the copy, holding a package. */
export function modulesWith(session: Session, name: string): string | undefined {
  for (let dir = session.dir; isInside(session.root, dir); dir = dirname(dir)) {
    if (existsSync(join(dir, 'node_modules', name, 'package.json'))) return join(dir, 'node_modules');
    if (dir === session.root) break;
  }
  return undefined;
}

/** Where this plugin's own files go inside the project in the temporary copy. */
export const VITEST_FOLDER = '.evidry-vitest';

const attached = (session: Session) => join(modulesWith(session, 'vitest') ?? session.dir, '.evidry');

/** Installs the matching package once per version. */
async function cached(version: string): Promise<string> {
  const folder = join(cacheFolder(), 'vitest-coverage', version);
  const modules = join(folder, 'node_modules');
  if (existsSync(join(modules, '@vitest', 'coverage-v8', 'package.json'))) return modules;

  // Installed beside the final place and then moved, so a broken install is never reused.
  const partial = `${folder}.${process.pid}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  writeFileSync(join(partial, 'package.json'), '{ "private": true }\n');
  try {
    // The version was checked to be a plain version number, so it is safe in a command line.
    await promisify(exec)(
      `npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund @vitest/coverage-v8@${version}`,
      { cwd: partial },
    );
    rmSync(folder, { recursive: true, force: true });
    renameSync(partial, folder);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw new RunnerError(
      `Could not install @vitest/coverage-v8@${version} for coverage: ${(error as Error).message.slice(-1000)}`,
    );
  }
  return modules;
}

/**
 * Makes coverage work in the copy. Returns the environment the run then needs. A project that
 * has the package keeps using its own, and in a container the image already holds it.
 */
export async function attachCoverage(session: Session): Promise<Record<string, string>> {
  if (session.contained || modulesWith(session, '@vitest/coverage-v8') && !existsSync(attached(session))) {
    return {};
  }
  const modules = modulesWith(session, 'vitest');
  if (!modules) throw new RunnerError('Vitest is not installed. Install the project dependencies first.');
  const manifest = readFileSync(join(modules, 'vitest', 'package.json'), 'utf8');
  const { version } = JSON.parse(manifest) as { version: string };
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
    throw new RunnerError(`Vitest has an unexpected version: ${version}`);
  }

  const tools = join(modules, '.evidry', 'node_modules');
  if (!existsSync(tools)) {
    cpSync(await cached(version), tools, { recursive: true, verbatimSymlinks: true });
    // Vitest first checks that the package can be found from the project.
    mkdirSync(join(modules, '@vitest'), { recursive: true });
    symlinkSync(
      join(tools, '@vitest', 'coverage-v8'),
      join(modules, '@vitest', 'coverage-v8'),
      process.platform === 'win32' ? 'junction' : undefined,
    );
  }
  // Vitest then imports it from its own folder, which is the user's: see runtime/vitest/resolve.mjs.
  const register = pathToFileURL(join(session.dir, VITEST_FOLDER, 'register.mjs')).href;
  return {
    NODE_OPTIONS: `--import=${register}`,
    EVIDRY_VITEST_TOOLS: pathToFileURL(join(modules, '.evidry', 'from-here.mjs')).href,
  };
}
