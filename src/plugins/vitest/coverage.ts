// Vitest needs a coverage package of its own version. Without a container, Evidry installs it
// into its own cache and attaches it to the temporary copy only (found in T03).
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RunnerError } from '../../runner/errors.js';
import type { Session } from '../session.js';
import { installCached, modulesWith } from '../tools.js';

/** Where this plugin's own files go inside the project in the temporary copy. */
export const VITEST_FOLDER = '.evidry-vitest';

/**
 * Makes coverage work in the copy. Returns the environment the run then needs. A project that
 * has the package keeps using its own, and in a container the image already holds it.
 */
export async function attachCoverage(session: Session): Promise<Record<string, string>> {
  if (session.contained) return {};
  const modules = modulesWith(session, 'vitest');
  if (!modules) throw new RunnerError('Vitest is not installed. Install the project dependencies first.');
  const tools = join(modules, '.evidry', 'node_modules');
  if (modulesWith(session, '@vitest/coverage-v8') && !existsSync(tools)) return {};

  if (!existsSync(tools)) {
    const manifest = readFileSync(join(modules, 'vitest', 'package.json'), 'utf8');
    const { version } = JSON.parse(manifest) as { version: string };
    const installed = await installCached(`vitest-coverage-${version}`, [`@vitest/coverage-v8@${version}`]);
    cpSync(installed, tools, { recursive: true, verbatimSymlinks: true });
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
