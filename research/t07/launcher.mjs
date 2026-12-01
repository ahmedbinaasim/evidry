// T07 throwaway: waits until it has been put in the job, then starts the real command.
import { spawn } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);
process.stdin.once('data', () => {
  process.stdin.destroy();
  const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  child.on('exit', (code) => process.exit(code ?? 1));
  child.on('error', () => process.exit(127));
});
process.stdin.once('end', () => setImmediate(() => process.stdin.destroyed || process.exit(125)));
