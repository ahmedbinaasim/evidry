// The safe runner: every test Evidry runs goes through here (spec section 11).
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import type { Settings } from '../settings.js';
import { buildImage, requireDocker, runInContainer } from './container.js';
import { allowedVariables, refuseModelKeys, testEnvironment } from './environment.js';
import { RunnerError } from './errors.js';
import { planImage } from './image.js';
import { type Command, runProcess, type RunResult } from './process.js';
import { createWorkspace, isInside, type Workspace } from './workspace.js';

export { RunnerError } from './errors.js';
export type { Command, RunResult } from './process.js';
export { addNewFile, type Workspace } from './workspace.js';

export interface TestRun extends Command {
  /** Folder to run in, relative to the repository. */
  cwd?: string;
  /** Extra variables a test runner needs. */
  env?: Record<string, string>;
  /** Defaults to test_timeout_seconds. */
  timeoutSeconds?: number;
  /** Result files to read afterwards from the copy, relative to the repository. */
  outputs?: string[];
}

export interface Runner {
  isolation: Settings['isolation'];
  /** What the user must be told about the protection of this run. */
  warnings: string[];
  /** In a container, the Python interpreter of each Python project in Evidry's own image. */
  python: Record<string, string>;
  copy(): Workspace;
  run(copy: Workspace, test: TestRun): Promise<RunResult>;
}

const LIMITED =
  'isolation is "none": tests run directly on this machine with limited protection. They can read and ' +
  'change files and use the network, installed packages are shared with the copy, and no memory limit applies.';
const MACOS = 'On macOS a process that detaches itself and clears its environment can outlive the run.';

function relativePath(copy: Workspace, path: string): string {
  const full = resolve(copy.dir, path);
  if (!isInside(copy.dir, full)) throw new RunnerError(`${path} is not inside the repository.`);
  return posix.normalize(path.replaceAll('\\', '/'));
}

/** Result files are deleted before a run, so the way to one must stay inside the copy. */
function resultPath(copy: Workspace, written: string): string {
  const path = relativePath(copy, written);
  let parent = dirname(resolve(copy.dir, path));
  while (!existsSync(parent)) parent = dirname(parent);
  if (path === '.' || !isInside(copy.dir, realpathSync.native(parent))) {
    throw new RunnerError(`${written} cannot be a result file.`);
  }
  return path;
}

/** Checks the protection that was asked for is available, and prepares it. */
export async function createRunner(
  repository: string,
  settings: Settings,
  options: { docker?: string } = {},
): Promise<Runner> {
  refuseModelKeys(settings.env, [settings.model?.api_key_env, settings.check_model?.api_key_env]);
  const contained = settings.isolation === 'container';
  const program = options.docker ?? 'docker';
  const warnings: string[] = [];
  let image = settings.image;
  let python: Record<string, string> = {};

  if (contained) {
    await requireDocker(program);
    if (!image) {
      const plan = planImage(repository, settings);
      try {
        await buildImage(program, plan);
      } finally {
        rmSync(plan.context, { recursive: true, force: true });
      }
      ({ tag: image, python } = plan);
    }
  } else {
    warnings.push(LIMITED);
    if (process.platform === 'darwin') warnings.push(MACOS);
  }

  const copy = () => createWorkspace(repository, { exclude: settings.exclude, linkModules: !contained });

  const run = async (workspace: Workspace, test: TestRun): Promise<RunResult> => {
    const cwd = relativePath(workspace, test.cwd ?? '.');
    const outputs = (test.outputs ?? []).map((output) => resultPath(workspace, output));
    // A result left from before must never be read as the result of this run.
    for (const output of outputs) rmSync(resolve(workspace.dir, output), { recursive: true, force: true });
    refuseModelKeys(Object.keys(test.env ?? {}));
    const timeoutMs = (test.timeoutSeconds ?? settings.test_timeout_seconds) * 1000;

    if (!contained) {
      return runProcess({
        command: test.command,
        args: test.args,
        cwd: resolve(workspace.dir, cwd),
        env: testEnvironment(workspace, settings.env, test.env),
        timeoutMs,
      });
    }
    return runInContainer({
      program,
      image: image!,
      built: !settings.image,
      dir: workspace.dir,
      cwd,
      command: test.command,
      args: test.args,
      env: { ...allowedVariables(settings.env), ...test.env },
      network: settings.network === 'on',
      memoryMb: settings.memory_limit_mb,
      timeoutMs,
      outputs,
    });
  };

  if (!contained && settings.network === 'off') {
    warnings.push('The network cannot be blocked without a container.');
  }
  return { isolation: settings.isolation, warnings, python, copy, run };
}
