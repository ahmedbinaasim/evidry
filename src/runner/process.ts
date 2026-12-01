// Running a command with a time limit that kills everything it started, without a container.
// Windows uses a job object; Linux and macOS use a watchdog process (found in T07).
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { capture } from './capture.js';
import { RunnerError } from './errors.js';

export interface Command {
  /** An executable. On Windows not a .cmd or .bat file: run `node` with the script instead. */
  command: string;
  args: string[];
}

export interface RunResult {
  timedOut: boolean;
  /** Only a container reports this. */
  outOfMemory: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

interface Options extends Command {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
}

const runtime = (name: string) => fileURLToPath(new URL(`../../runtime/${name}`, import.meta.url));

/** Waits for the command, calling `stop` on the time limit and when the process ends. */
function finish(child: ChildProcess, timeoutMs: number, stop: () => void): Promise<RunResult> {
  const began = performance.now();
  const stdout = capture(child.stdout!);
  const stderr = capture(child.stderr!);
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      stop();
      reject(error);
    });
    child.on('exit', () => {
      clearTimeout(timer);
      stop();
      // A process that escaped could hold the output pipes open; do not wait for it.
      grace = setTimeout(() => {
        child.stdout!.destroy();
        child.stderr!.destroy();
      }, 2000);
    });
    child.on('close', (code) => {
      clearTimeout(grace);
      resolve({
        timedOut,
        outOfMemory: false,
        code: timedOut ? null : code,
        stdout: stdout(),
        stderr: stderr(),
        durationMs: Math.round(performance.now() - began),
      });
    });
  });
}

interface JobFunctions {
  create(security: null, name: null): unknown;
  set(job: unknown, kind: number, info: Buffer, length: number): boolean;
  open(access: number, inherit: boolean, pid: number): unknown;
  assign(job: unknown, process: unknown): boolean;
  terminate(job: unknown, code: number): boolean;
  close(handle: unknown): boolean;
}

let functions: JobFunctions | undefined;

function jobFunctions(): JobFunctions {
  if (functions) return functions;
  if (process.arch !== 'x64' && process.arch !== 'arm64') {
    throw new RunnerError('Running tests without a container needs 64-bit Windows.');
  }
  try {
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi');
    const kernel = koffi.load('kernel32.dll');
    functions = {
      create: kernel.func('void* __stdcall CreateJobObjectW(void*, void*)'),
      set: kernel.func('bool __stdcall SetInformationJobObject(void*, int, void*, uint32)'),
      open: kernel.func('void* __stdcall OpenProcess(uint32, bool, uint32)'),
      assign: kernel.func('bool __stdcall AssignProcessToJobObject(void*, void*)'),
      terminate: kernel.func('bool __stdcall TerminateJobObject(void*, uint32)'),
      close: kernel.func('bool __stdcall CloseHandle(void*)'),
    } as unknown as JobFunctions;
  } catch (error) {
    throw new RunnerError(
      `Evidry cannot control the processes tests start, so it will not run them: ${(error as Error).message}`,
    );
  }
  return functions;
}

function runInJob({ command, args, cwd, env, timeoutMs }: Options): Promise<RunResult> {
  const job = jobFunctions();
  const handle = job.create(null, null);
  const limits = Buffer.alloc(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, 64-bit
  limits.writeUInt32LE(0x2000, 16); // kill everything when the job is closed; no breaking away
  if (!handle || !job.set(handle, 9, limits, limits.length)) {
    throw new RunnerError('Windows would not create a job object for the test run.');
  }
  const child = spawn(process.execPath, [runtime('launcher.mjs'), command, ...args], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const opened = child.pid ? job.open(0x101, false, child.pid) : null; // set quota, terminate
  if (!opened || !job.assign(handle, opened)) {
    child.kill('SIGKILL');
    job.close(handle);
    throw new RunnerError('Windows would not put the test run in a job object.');
  }
  job.close(opened);
  (child.stdin as Writable).end('go\n');

  let open = true;
  return finish(child, timeoutMs, () => {
    if (!open) return;
    open = false;
    job.terminate(handle, 1);
    job.close(handle);
  });
}

function runUnderWatchdog({ command, args, cwd, env, timeoutMs }: Options): Promise<RunResult> {
  const child = spawn(process.execPath, [runtime('watchdog.mjs'), randomUUID(), command, ...args], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    // Its own group, so Ctrl+C reaches Evidry first and the watchdog then cleans up.
    detached: true,
  });
  return finish(child, timeoutMs, () => child.stdio[3]?.destroy());
}

export async function runProcess(options: Options): Promise<RunResult> {
  if (!existsSync(options.cwd)) throw new RunnerError(`${options.cwd} does not exist.`);
  return process.platform === 'win32' ? runInJob(options) : runUnderWatchdog(options);
}
