// T07 throwaway: ways to run a command with a time limit and kill what it started.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const windows = process.platform === 'win32';

/** Resolves when the command ends or the limit passes; calls `cleanup` either way. */
function finish(child, limit, cleanup) {
  return new Promise((resolve) => {
    let timedOut = false;
    const timer = setTimeout(async () => {
      timedOut = true;
      await cleanup();
    }, limit);
    child.on('exit', async (code) => {
      clearTimeout(timer);
      if (!timedOut) await cleanup();
      resolve({ timedOut, code });
    });
  });
}

// --- Baselines -------------------------------------------------------------

/** Kill only the process that was started. */
const childOnly = (command, args, { limit, env }) => {
  const child = spawn(command, args, { env, stdio: 'ignore' });
  return finish(child, limit, () => child.kill('SIGKILL'));
};

/** Windows: taskkill walks the parent and child links. */
const taskkill = (command, args, { limit, env }) => {
  const child = spawn(command, args, { env, stdio: 'ignore' });
  return finish(child, limit, () => run('taskkill', ['/pid', String(child.pid), '/T', '/F']).catch(() => {}));
};

// --- Windows: a job object --------------------------------------------------

let job; // loaded once
function loadJobs() {
  const koffi = createRequire(import.meta.url)('koffi');
  const kernel = koffi.load('kernel32.dll');
  return {
    create: kernel.func('void* __stdcall CreateJobObjectW(void*, void*)'),
    set: kernel.func('bool __stdcall SetInformationJobObject(void*, int, void*, uint32)'),
    open: kernel.func('void* __stdcall OpenProcess(uint32, bool, uint32)'),
    assign: kernel.func('bool __stdcall AssignProcessToJobObject(void*, void*)'),
    terminate: kernel.func('bool __stdcall TerminateJobObject(void*, uint32)'),
    close: kernel.func('bool __stdcall CloseHandle(void*)'),
  };
}

/**
 * A launcher is put in the job first and only then told to start the command, so nothing
 * can start outside the job. Breakaway is not allowed, and closing the job kills it all.
 */
const jobObject = (command, args, { limit, env }) => {
  job ??= loadJobs();
  const handle = job.create(null, null);
  const limits = Buffer.alloc(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, 64-bit
  limits.writeUInt32LE(0x2000, 16); // KILL_ON_JOB_CLOSE
  if (!handle || !job.set(handle, 9, limits, limits.length)) throw new Error('cannot make a job');

  const launcher = fileURLToPath(new URL('./launcher.mjs', import.meta.url));
  const child = spawn(process.execPath, [launcher, command, ...args], { env, stdio: ['pipe', 'ignore', 'ignore'] });
  const opened = job.open(0x101, false, child.pid); // SET_QUOTA | TERMINATE
  if (!opened || !job.assign(handle, opened)) {
    child.kill('SIGKILL');
    throw new Error('cannot put the process in the job');
  }
  job.close(opened);
  child.stdin.end('go\n');
  let open = true;
  return finish(child, limit, () => {
    if (!open) return;
    open = false;
    job.terminate(handle, 1);
    job.close(handle);
  });
};

// --- Linux and macOS ----------------------------------------------------------

function signal(pid) {
  try {
    process.kill(pid, 'SIGKILL');
    return true;
  } catch {
    return false;
  }
}

/** Processes whose environment holds this run's tag, wherever they moved to. */
function tagged(tag) {
  const wanted = `EVIDRY_RUN=${tag}`;
  if (process.platform === 'linux') {
    return readdirSync('/proc').filter((name) => /^\d+$/.test(name)).filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(wanted);
      } catch {
        return false; // gone, or another user's
      }
    }).map(Number);
  }
  const list = execFileSync('ps', ['-AEww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return list.split('\n').filter((line) => line.includes(wanted)).map((line) => parseInt(line, 10));
}

const grouped = (sweep) => (command, args, { limit, env }) => {
  const tag = randomUUID();
  const child = spawn(command, args, { env: { ...env, EVIDRY_RUN: tag }, stdio: 'ignore', detached: true });
  return finish(child, limit, () => {
    signal(-child.pid); // the whole process group
    if (!sweep) return;
    // Repeat: something may start while the list is being read.
    for (let round = 0; round < 20; round++) {
      const left = tagged(tag).filter((pid) => pid !== process.pid);
      if (left.length === 0) return;
      left.forEach(signal);
    }
  });
};

/** A watchdog process owns the run, so clean-up still happens if Evidry is killed. */
const watchdog = (command, args, { limit, env }) => {
  const script = fileURLToPath(new URL('./watchdog.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, randomUUID(), command, ...args],
    { env, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], detached: true });
  return finish(child, limit, () => child.stdio[3].destroy());
};

export const METHODS = windows
  ? { 'child only': childOnly, 'taskkill /T': taskkill, 'job object': jobObject }
  : { 'child only': childOnly, 'process group': grouped(false), 'group + tag sweep': grouped(true), watchdog };

export const BEST = windows ? 'job object' : 'watchdog';
