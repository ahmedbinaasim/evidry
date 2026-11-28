import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export interface Output {
  out(text: string): void;
  err(text: string): void;
}

const HELP = `Usage: evidry [options]

Writes unit tests and QA cases, and shows the evidence for each one.
This is an unfinished build: no commands are available yet.

Options:
  -h, --help     Show this help
  -v, --version  Show the version`;

function version(): string {
  const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  return (JSON.parse(manifest) as { version: string }).version;
}

function parse(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
}

/** Runs the command line and returns its exit code (spec section 3). */
export function run(args: string[], output: Output): number {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    output.err((error as Error).message);
    return 2;
  }

  const [command] = parsed.positionals;
  if (command !== undefined) {
    output.err(`Unknown command: ${command}`);
    return 2;
  }
  output.out(parsed.values.version ? version() : HELP);
  return 0;
}
