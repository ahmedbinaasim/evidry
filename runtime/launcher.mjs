// Windows. Evidry puts this process in a job object and only then says "go", so nothing
// the command starts can be outside the job.
import { spawn } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);
let started = false;

process.stdin.once('data', () => {
  started = true;
  process.stdin.destroy();
  const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  child.on('error', (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 127;
  });
  child.on('exit', (code) => process.exit(code ?? 1));
});
process.stdin.once('end', () => {
  if (!started) process.exit(125);
});
