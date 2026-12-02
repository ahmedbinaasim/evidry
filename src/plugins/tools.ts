// Tools Evidry brings (the coverage package, StrykerJS): installed once into Evidry's own
// cache, and attached to the temporary copy only. Nothing is written into the user's folders.
import { exec } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { RunnerError } from '../runner/errors.js';
import { isInside } from '../runner/workspace.js';
import type { Session } from './session.js';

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

/** A folder of this name inside an install means the install finished. */
export const INSTALLED = '.evidry-installed';

/**
 * Puts a finished install where others will find it. If another run finished the same install
 * first, theirs stays, since it may be in use, and this one is thrown away.
 */
export function publish(partial: string, folder: string, inside: string): void {
  const done = (where: string) => existsSync(join(where, inside, INSTALLED));
  if (done(folder)) {
    rmSync(partial, { recursive: true, force: true });
    return;
  }
  // Left from an install that did not finish; nothing uses it.
  rmSync(folder, { recursive: true, force: true });
  try {
    renameSync(partial, folder);
  } catch (error) {
    // Someone else finished in the meantime.
    rmSync(partial, { recursive: true, force: true });
    if (!done(folder)) throw error;
  }
}

const EXACT = /^(@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(-[\w.]+)?$/;

/**
 * Installs exact package versions once, without the packages they only expect to find
 * (`--legacy-peer-deps`) and without running install scripts. Returns the node_modules folder.
 */
export async function installCached(key: string, packages: string[]): Promise<string> {
  const folder = join(cacheFolder(), 'tools', key);
  const modules = join(folder, 'node_modules');
  if (existsSync(join(modules, INSTALLED))) return modules;

  // Names and versions were checked, so they are safe in a command line.
  const bad = packages.find((name) => !EXACT.test(name));
  if (bad) throw new RunnerError(`Cannot install ${bad}: it needs an exact version.`);

  // Installed beside the final place and then moved, so a broken install is never reused.
  const partial = `${folder}.${randomUUID()}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  writeFileSync(join(partial, 'package.json'), '{ "private": true }\n');
  try {
    await promisify(exec)(
      `npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund ${packages.join(' ')}`,
      { cwd: partial },
    );
    writeFileSync(join(partial, 'node_modules', INSTALLED), '');
    publish(partial, folder, 'node_modules');
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw new RunnerError(
      `Could not install ${packages.join(' ')}: ${(error as Error).message.slice(-1000)}`,
    );
  }
  return modules;
}
