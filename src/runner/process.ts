// Running a command with a time limit that kills everything it started, without a container.
// Windows uses a job object, made by PowerShell; Linux and macOS use a watchdog process (T07).
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from './capture.js';
import { RunnerError } from './errors.js';
import { findExecutable, isBatchFile, quoteArguments } from './windows.js';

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

const POWERSHELL = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

const notRun = (stderr: string): RunResult => ({
  timedOut: false,
  outOfMemory: false,
  code: 127,
  stdout: '',
  stderr,
  durationMs: 0,
});

/**
 * Windows: PowerShell puts itself in a job object and then starts the command, so everything
 * the command starts is in the job. See runtime/windows-job.ps1.
 */
function runInJob({ command, args, cwd, env, timeoutMs }: Options): Promise<RunResult> {
  const program = findExecutable(command, env);
  if (!program) return Promise.resolve(notRun(`${command} was not found on the path.\n`));
  if (isBatchFile(program)) {
    return Promise.resolve(notRun(`${program} is a batch file: run node with its script instead.\n`));
  }

  const exitFile = join(env.TEMP ?? tmpdir(), `evidry-exit-${randomUUID()}`);
  const script = readFileSync(runtime('windows-job.ps1'), 'utf8');
  const child = spawn(
    POWERSHELL,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    {
      cwd,
      // PowerShell starts with the normal environment and gives the command only `env`. The work
      // goes in variables too, which the script clears before starting the command.
      env: {
        ...process.env,
        EVIDRY_JOB_FILE: program,
        EVIDRY_JOB_LINE: quoteArguments(args),
        EVIDRY_JOB_EXIT: exitFile,
        EVIDRY_JOB_ENV: JSON.stringify(env),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  // Stopping PowerShell closes the job, which stops everything in it.
  const result = finish(child, timeoutMs, () => child.kill());
  return result.then((run) => {
    let code: number | null = run.code;
    if (!run.timedOut) {
      if (existsSync(exitFile)) code = Number(readFileSync(exitFile, 'utf8'));
      else if (run.code === 126) throw new RunnerError(`The test run could not be controlled: ${run.stderr.trim()}`);
    }
    rmSync(exitFile, { force: true });
    return { ...run, code: run.timedOut ? null : code };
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
