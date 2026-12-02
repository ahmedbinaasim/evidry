// Running tests in a Docker container with the copy put into it, nothing mounted (T06).
import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, posix, sep } from 'node:path';
import { capture } from './capture.js';
import { RunnerError } from './errors.js';
import type { ImagePlan } from './image.js';
import type { Command, RunResult } from './process.js';

interface DockerResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function docker(
  program: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number; onTimeout?: () => void } = {},
): Promise<DockerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env: options.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    const timer = options.timeoutMs ? setTimeout(() => options.onTimeout?.(), options.timeoutMs) : undefined;
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout(), stderr: stderr() });
    });
  });
}

async function must(program: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await docker(program, args, { env });
  if (result.code !== 0) {
    throw new RunnerError(`docker ${args[0]} failed: ${result.stderr.trim().slice(-2000)}`);
  }
  return result.stdout.trim();
}

/** Throws unless Docker can run Linux containers. Evidry never falls back on its own. */
export async function requireDocker(program: string): Promise<void> {
  let found = '';
  try {
    const result = await docker(program, ['info', '--format', '{{.OSType}}']);
    if (result.code === 0) found = result.stdout.trim();
  } catch {
    // not installed
  }
  if (found !== 'linux') {
    throw new RunnerError(
      'Docker with Linux containers is not available. Start it, or set "isolation: none" in evidry.yaml ' +
        'to run tests directly on this machine, with limited protection.',
    );
  }
}

/** Builds the image unless one for these lock files exists. The network is used only here. */
export async function buildImage(program: string, plan: ImagePlan): Promise<void> {
  if ((await docker(program, ['image', 'inspect', plan.tag])).code === 0) return;
  const result = await docker(program, ['build', '--progress=plain', '-t', plan.tag, plan.context]);
  if (result.code !== 0) {
    throw new RunnerError(`The test image could not be built:\n${result.stderr.slice(-4000)}`);
  }
}

export interface ContainerRun extends Command {
  program: string;
  image: string;
  /** True for the image Evidry built, which has its own entry script. */
  built: boolean;
  /** The copy of the repository on this machine. */
  dir: string;
  cwd: string;
  /** Variables the test may see. Their values are not put on the command line. */
  env: Record<string, string>;
  network: boolean;
  memoryMb: number;
  timeoutMs: number;
  /** Files or folders to bring back, relative to the repository. */
  outputs: string[];
}

/** A link brought out of a container would be followed on this machine, so none is kept. */
function removeLinks(path: string): void {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (info.isDirectory()) {
    for (const name of readdirSync(path)) removeLinks(join(path, name));
  } else if (!info.isFile()) {
    rmSync(path, { force: true });
  }
}

export async function runInContainer(run: ContainerRun): Promise<RunResult> {
  const { program } = run;
  const clientEnv = { ...process.env, ...run.env };
  const create = [
    'create',
    '--init',
    '--memory', `${run.memoryMb}m`,
    '--memory-swap', `${run.memoryMb}m`,
    '--pids-limit', '4096',
    '--security-opt', 'no-new-privileges',
    '--workdir', posix.join('/work', run.cwd),
    ...(run.network ? [] : ['--network', 'none']),
    '--env', 'CI=true',
    // A planted change must never be hidden by compiled code kept from before.
    '--env', 'PYTHONDONTWRITEBYTECODE=1',
    ...Object.keys(run.env).flatMap((name) => ['--env', name]),
    ...(run.built
      ? // A second limit inside the container, in case Evidry dies and cannot kill it.
        ['--env', `EVIDRY_LIMIT=${Math.ceil(run.timeoutMs / 1000) + 30}`, run.image, run.command]
      : ['--entrypoint', run.command, run.image]),
    ...run.args,
  ];
  const id = (await must(program, create, clientEnv)).split('\n').pop()!;
  try {
    await must(program, ['cp', `${run.dir}${sep}.`, `${id}:/work`]);
    const began = performance.now();
    let timedOut = false;
    const started = await docker(program, ['start', '--attach', id], {
      timeoutMs: run.timeoutMs,
      // Stopping the client would leave the container running; the container is what is killed.
      onTimeout: () => {
        timedOut = true;
        void docker(program, ['kill', id]).catch(() => {});
      },
    });
    const durationMs = Math.round(performance.now() - began);
    const state = JSON.parse(await must(program, ['inspect', '--format', '{{json .State}}', id])) as {
      ExitCode: number;
      OOMKilled: boolean;
    };
    for (const output of run.outputs) {
      const target = join(run.dir, output);
      mkdirSync(dirname(target), { recursive: true });
      await docker(program, ['cp', `${id}:${posix.join('/work', output)}`, target]);
      removeLinks(target);
    }
    return {
      timedOut,
      outOfMemory: state.OOMKilled,
      code: timedOut ? null : state.ExitCode,
      stdout: started.stdout,
      stderr: started.stderr,
      durationMs,
    };
  } finally {
    await docker(program, ['rm', '--force', id]);
  }
}
