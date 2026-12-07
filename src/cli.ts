import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { init } from './commands/init.js';
import { qa } from './commands/qa.js';
import { reportCommand } from './commands/report.js';
import { unit } from './commands/unit.js';
import type { Context, Output } from './commands/context.js';
import { FileProblem } from './files/index.js';
import { DiffProblem } from './unit/changes.js';
import { ConsentError, ModelConfigError, ModelError, SpendLimitError } from './model/index.js';
import { loadSettings, SETTINGS_FILE, SettingsError } from './settings.js';

export type { Context, Output } from './commands/context.js';

const HELP = `Usage: evidry <command> [options]

Writes unit tests and QA cases, and shows the evidence for each one.
This is an unfinished build.

Commands:
  init            Write evidry.yaml from what is found here
  qa <file>...    Propose rules, open questions and QA cases from requirement files
  unit <path>...  Write unit tests for files or folders, and keep those that prove something
  diff <branch>   The same as unit, only for functions this branch changed
  report          Re-run the linked tests and say what each rule stands on; no model is called

Options:
  --feature <name>  With unit and diff: use only the rules of one feature
  --dry-run      List what would be sent and a rough cost, without calling a model
  --yes-send     Allow sending to the model for this run only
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
      'dry-run': { type: 'boolean' },
      'yes-send': { type: 'boolean' },
      feature: { type: 'string' },
    },
  });
}

/** The folder with evidry.yaml, looking upwards from where the command was started. */
function findRepository(from: string): string {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, SETTINGS_FILE))) return dir;
    if (dirname(dir) === dir) return resolve(from);
  }
}

/** Asks on the terminal, when there is one. */
function terminal(): Context['ask'] {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  return async (question) => {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return /^y(es)?$/i.test((await lines.question(`${question}\nContinue? [y/N] `)).trim());
    } finally {
      lines.close();
    }
  };
}

export const defaultContext = (): Context => ({ cwd: process.cwd(), env: process.env, ask: terminal() });

/** Runs the command line and returns its exit code (spec section 3). */
export async function run(args: string[], output: Output, context: Context = defaultContext()): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    output.err((error as Error).message);
    return 2;
  }

  const [command, ...rest] = parsed.positionals;
  if (command === undefined) {
    output.out(parsed.values.version ? version() : HELP);
    return 0;
  }
  if (!['init', 'qa', 'unit', 'diff', 'report'].includes(command)) {
    output.err(`Unknown command: ${command}`);
    return 2;
  }
  if (parsed.values.help) {
    output.out(HELP);
    return 0;
  }

  try {
    if (command === 'init') {
      if (rest.length === 0) return await init(output, context);
      output.err('"evidry init" takes no arguments.');
      return 2;
    }
    const repository = findRepository(context.cwd);
    const settings = loadSettings(repository);
    const files = rest.map((path) => relative(repository, resolve(context.cwd, path)) || '.');
    const common = { dryRun: Boolean(parsed.values['dry-run']), yesSend: Boolean(parsed.values['yes-send']), repository, settings };
    if (command === 'report') return await reportCommand({ repository, settings }, output, context);
    if (command === 'diff') {
      if (rest.length !== 1) {
        output.err('Say which branch to compare with: evidry diff <branch>');
        return 2;
      }
      return await unit({ ...common, paths: [], against: rest[0], feature: parsed.values.feature }, output, context);
    }
    if (command === 'unit') return await unit({ ...common, paths: files, feature: parsed.values.feature }, output, context);
    return await qa({ ...common, files }, output, context);
  } catch (error) {
    output.err(describe(error));
    return 2;
  }
}

function describe(error: unknown): string {
  if (error instanceof SettingsError) return `${SETTINGS_FILE} needs attention:\n${error.problems.map((p) => `  ${p}`).join('\n')}`;
  if (error instanceof FileProblem || error instanceof Error) {
    const known = [ConsentError, DiffProblem, ModelConfigError, ModelError, SpendLimitError].some((type) => error instanceof type);
    return known || error instanceof FileProblem ? error.message : `Evidry stopped: ${error.message}`;
  }
  return `Evidry stopped: ${String(error)}`;
}
