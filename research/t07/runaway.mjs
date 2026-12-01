// T07 throwaway: a fake test run that misbehaves. Usage: node runaway.mjs <role> <folder>
// Every long-lived process beats into <folder>/<pid>.beat, and gives up after 60 s regardless.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [role, folder] = process.argv.slice(2);
const self = fileURLToPath(import.meta.url);

const beat = () => {
  const write = () => appendFileSync(`${folder}/${process.pid}.beat`, '.');
  write();
  setInterval(write, 50);
  setTimeout(() => process.exit(0), 60_000);
};
const start = (next, options = {}) =>
  spawn(process.execPath, [self, next, folder], { stdio: 'ignore', ...options });
const detached = (next, env) => start(next, { detached: true, ...(env && { env }) }).unref();

// What a process would need to keep running without the secret tag Evidry added.
const scrubbed = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'EVIDRY_RUN'));

const roles = {
  sleeper: () => beat(),
  child: () => { beat(); start('sleeper'); },
  grandchild: () => { beat(); start('child'); },
  // The middle process exits at once, leaving its child with no living parent.
  orphan: () => { beat(); start('leave-behind'); },
  'leave-behind': () => { start('sleeper').unref(); },
  detached: () => { beat(); detached('sleeper'); },
  'detached-orphan': () => { beat(); start('leave-detached'); },
  'leave-detached': () => detached('sleeper'),
  'scrubbed-detached-orphan': () => { beat(); start('leave-scrubbed'); },
  'leave-scrubbed': () => detached('sleeper', scrubbed),
  // A system program, whose environment macOS may refuse to show.
  'system-shell': () => { beat(); start('leave-shell'); },
  'leave-shell': () =>
    spawn('/bin/sh', ['-c', 'i=0; while [ $i -lt 600 ]; do echo . >> "$0/$$.beat"; i=$((i+1)); sleep 0.1; done', folder],
      { stdio: 'ignore', detached: true }).unref(),
  'ignores-signals': () => {
    beat();
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => {});
  },
  'keeps-spawning': () => {
    beat();
    let made = 0;
    setInterval(() => { if (made++ < 100) detached('sleeper'); }, 40);
  },
  'busy-loop': () => {
    appendFileSync(`${folder}/${process.pid}.beat`, '.');
    start('sleeper');
    const until = Date.now() + 60_000;
    while (Date.now() < until) appendFileSync(`${folder}/${process.pid}.beat`, '.');
  },
  // The "test" finishes normally but leaves a server behind.
  'passes-leaving-server': () => { detached('sleeper'); setTimeout(() => process.exit(0), 600); },
};

roles[role]();
