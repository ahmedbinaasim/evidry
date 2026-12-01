// T07 throwaway, Linux and macOS: runs the command and cleans up when the command ends or
// when stdin closes, which happens on a time limit and also if Evidry itself dies.
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const [tag, command, ...args] = process.argv.slice(2);
const linux = process.platform === 'linux';

// Linux: orphans are handed to this process instead of init, so they stay findable.
if (linux) {
  const libc = createRequire(import.meta.url)('koffi').load('libc.so.6');
  const prctl = libc.func('int prctl(int, unsigned long, unsigned long, unsigned long, unsigned long)');
  if (prctl(36 /* PR_SET_CHILD_SUBREAPER */, 1, 0, 0, 0) !== 0) process.exit(125);
}

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return ''; // gone, or another user's
  }
};
const pids = () => readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number);

/** Living processes that descend from this one. */
function descendants() {
  const children = new Map();
  for (const pid of pids()) {
    const stat = read(`/proc/${pid}/stat`);
    const [state, parent] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (!stat || state === 'Z') continue;
    (children.get(Number(parent)) ?? children.set(Number(parent), []).get(Number(parent))).push(pid);
  }
  const found = [];
  const visit = (pid) => (children.get(pid) ?? []).forEach((child) => { found.push(child); visit(child); });
  visit(process.pid);
  return found;
}

/** Processes whose environment holds this run's tag. */
function tagged() {
  const wanted = `EVIDRY_RUN=${tag}`;
  if (linux) return pids().filter((pid) => read(`/proc/${pid}/environ`).split('\0').includes(wanted));
  const list = execFileSync('ps', ['-AEww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return list.split('\n').filter((line) => line.includes(wanted)).map((line) => parseInt(line, 10));
}

const signal = (pid) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch { /* already gone */ }
};

const child = spawn(command, args, { env: { ...process.env, EVIDRY_RUN: tag }, stdio: ['ignore', 'inherit', 'inherit'], detached: true });

let cleaning = false;
async function cleanUp(code) {
  if (cleaning) return;
  cleaning = true;
  signal(-child.pid); // the whole process group
  for (let round = 0; round < 50; round++) {
    const left = [...new Set([...tagged(), ...(linux ? descendants() : [])])].filter((pid) => pid !== process.pid);
    if (left.length === 0) break;
    left.forEach(signal);
    await sleep(5);
  }
  process.exit(code);
}

child.on('error', () => process.exit(127));
child.on('exit', (code) => cleanUp(code ?? 1));
// Pipe from Evidry. It carries nothing; closing it means "kill everything".
const lifeline = new Socket({ fd: 3, readable: true, writable: false });
lifeline.on('data', () => {});
lifeline.on('end', () => cleanUp(124));
lifeline.on('error', () => cleanUp(124));
