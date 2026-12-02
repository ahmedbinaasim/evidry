// Coverage for pytest comes from coverage.py. A project that has it keeps using its own; one
// that does not gets Evidry's pinned copy from Evidry's cache, put on the path of the run only.
// The project's Python environment is never changed (spec section 14).
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { RunnerError } from '../../runner/errors.js';
import type { Session } from '../session.js';
import { cacheFolder } from '../tools.js';

export const COVERAGE = '7.17.5';

const run = promisify(execFile);

async function output(python: string, args: string[], cwd: string): Promise<string | undefined> {
  try {
    return (await run(python, args, { cwd, encoding: 'utf8' })).stdout.trim();
  } catch {
    return undefined;
  }
}

/** True when the project's own Python can already import coverage. */
async function hasCoverage(session: Session): Promise<boolean> {
  const result = await session.run({ command: session.python!, args: ['-c', 'import coverage'] });
  return result.code === 0;
}

/**
 * The folder to add to PYTHONPATH so that the run can import coverage, or undefined when the
 * run needs nothing added. Without a container it installs coverage into Evidry's cache once
 * per Python version and system.
 */
export async function coveragePath(session: Session): Promise<string | undefined> {
  if (session.contained || (await hasCoverage(session))) return undefined;

  const python = session.python!;
  // The folder is where Python is run from, so it has to exist on a machine used for the first time.
  mkdirSync(cacheFolder(), { recursive: true });
  const where = await output(
    python,
    ['-c', 'import sys, sysconfig; print(f"{sys.version_info[0]}.{sys.version_info[1]}-{sysconfig.get_platform()}")'],
    cacheFolder(),
  );
  if (!where || !/^[\w.-]+$/.test(where)) {
    throw new RunnerError(`Could not run Python to prepare coverage: ${python}`);
  }
  const folder = join(cacheFolder(), 'tools', `coverage-${COVERAGE}-${where}`);
  const target = join(folder, 'packages');
  if (existsSync(join(target, '.evidry-installed'))) return target;

  // Installed beside the final place and then moved, so a broken install is never reused.
  const partial = `${folder}.${process.pid}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(join(partial, 'packages'), { recursive: true });
  try {
    await run(
      python,
      [
        '-m', 'pip', 'install', '--target', join(partial, 'packages'), '--no-deps', '--no-input',
        '--disable-pip-version-check', `coverage==${COVERAGE}`,
      ],
      { cwd: partial, encoding: 'utf8' },
    );
    writeFileSync(join(partial, 'packages', '.evidry-installed'), '');
    rmSync(folder, { recursive: true, force: true });
    renameSync(partial, folder);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    const text = ((error as { stderr?: string }).stderr ?? (error as Error).message).slice(-800);
    throw new RunnerError(
      `Coverage needs coverage.py, and installing it for ${python} failed. Install coverage in the ` +
        `project's environment or use a container.\n${text}`,
    );
  }
  return target;
}

