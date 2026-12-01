// Linux and macOS. Runs the command and kills everything it started when the command ends,
// or when the pipe on file descriptor 3 closes: on a time limit, and also if Evidry dies.
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const [tag, command, ...args] = process.argv.slice(2);
const linux = process.platform === 'linux';

// Linux: orphans are handed to this process instead of init, so they can still be found.
if (linux) {
  let adopted = false;
  try {
    const libc = createRequire(import.meta.url)('koffi').load('libc.so.6');
    const prctl = libc.func('int prctl(int, unsigned long, unsigned long, unsigned long, unsigned long)');
    adopted = prctl(36 /* PR_SET_CHILD_SUBREAPER */, 1, 0, 0, 0) === 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
  }
  if (!adopted) {
    process.stderr.write('evidry: cannot watch the processes a test starts on this system\n');
    process.exit(125);
  }
}

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return ''; // gone, or another user's
  }
};
const processes = () => readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number);

function descendants() {
  const children = new Map();
  for (const pid of processes()) {
    const stat = read(`/proc/${pid}/stat`);
    const [state, parent] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (!stat || state === 'Z') continue;
    const key = Number(parent);
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(pid);
  }
  const found = [];
  const visit = (pid) => {
    for (const child of children.get(pid) ?? []) {
      found.push(child);
      visit(child);
    }
  };
  visit(process.pid);
  return found;
}

function tagged() {
  const wanted = `EVIDRY_RUN=${tag}`;
  if (linux) return processes().filter((pid) => read(`/proc/${pid}/environ`).split('\0').includes(wanted));
  const list = execFileSync('ps', ['-AEww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return list.split('\n').filter((line) => line.includes(wanted)).map((line) => parseInt(line, 10));
}

const kill = (pid) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
};

const child = spawn(command, args, {
  env: { ...process.env, EVIDRY_RUN: tag },
  stdio: ['ignore', 'inherit', 'inherit'],
  detached: true,
});

let cleaning = false;
async function cleanUp(code) {
  if (cleaning) return;
  cleaning = true;
  if (child.pid) kill(-child.pid); // the whole process group
  for (let round = 0; round < 50; round++) {
    const left = new Set([...tagged(), ...(linux ? descendants() : [])]);
    left.delete(process.pid);
    if (left.size === 0) break;
    left.forEach(kill);
    await sleep(5);
  }
  process.exit(code);
}

child.on('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  cleanUp(127);
});
child.on('exit', (code) => cleanUp(code ?? 1));

// A socket, not a file stream: a file stream would keep this process from exiting.
const lifeline = new Socket({ fd: 3, readable: true, writable: false });
lifeline.on('data', () => {});
lifeline.on('end', () => cleanUp(124));
lifeline.on('error', () => cleanUp(124));
