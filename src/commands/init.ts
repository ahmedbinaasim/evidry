// `evidry init` (spec section 3): finds the projects, their languages and test runners and whether
// a model key is set, and writes evidry.yaml for the person to edit. Nothing else.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { javascriptLanguage } from '../plugins/javascript/index.js';
import { pythonLanguage } from '../plugins/python/index.js';
import type { Project } from '../plugins/types.js';
import { SETTINGS_FILE } from '../settings.js';
import type { Context, Output } from './context.js';

/** The providers whose key has a usual name, with an inexpensive model to start from. */
const PROVIDERS = [
  { provider: 'anthropic', variable: 'ANTHROPIC_API_KEY', model: 'claude-haiku-5-5' },
  { provider: 'openai', variable: 'OPENAI_API_KEY', model: 'gpt-6-luna' },
  { provider: 'google', variable: 'GEMINI_API_KEY', model: 'gemini-3.5-flash-lite' },
];

/** The top of the Git repository, or else the folder the command was started in. */
function topFolder(from: string): string {
  try {
    const top = execFileSync('git', ['-C', from, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return resolve(top.trim());
  } catch {
    return resolve(from);
  }
}

const existing = (from: string): string | undefined => {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, SETTINGS_FILE))) return join(dir, SETTINGS_FILE);
    if (dirname(dir) === dir) return undefined;
  }
};

const value = (text: string) => (/^[\w./-]+$/.test(text) ? text : JSON.stringify(text));

export function settingsText(projects: Project[], env: Context['env']): string {
  // Only whether a variable is set is looked at; its value is never read into the file.
  const found = PROVIDERS.filter((p) => env[p.variable]);
  const chosen = found[0] ?? PROVIDERS[0]!;
  const model = ['model:', `  provider: ${chosen.provider}`, `  name: ${chosen.model}`];
  const modelBlock = found.length
    ? [
        `# ${chosen.variable} is set here. Change the model to the one you want to pay for.`,
        ...found.slice(1).map((p) => `# ${p.variable} is set too: provider ${p.provider}.`),
        ...model,
      ]
    : [
        '# No model key was found. Set one in your environment (never in this file) and remove the',
        `# "#" below: ${PROVIDERS.map((p) => p.variable).join(', ')}.`,
        ...model.map((line) => `# ${line}`),
      ];
  return [
    '# Settings for Evidry. Written by "evidry init"; edit as you like. No secrets belong here.',
    'projects:',
    ...projects.map((p) => `  - { path: ${value(p.path)}, language: ${p.language}, test_runner: ${p.test_runner} }`),
    '',
    ...modelBlock,
    '',
    '# Tests run in a Docker container. Without Docker, remove the "#" below; protection is then limited.',
    '# isolation: none',
    '',
    '# The most one run may spend on the model, in US dollars.',
    '# spend_limit_usd: 2',
    '',
  ].join('\n');
}

export async function init(output: Output, context: Context): Promise<number> {
  const present = existing(context.cwd);
  if (present) {
    output.err(`${present} is already there. Edit it, or delete it to have it written again.`);
    return 2;
  }
  const repository = topFolder(context.cwd);
  const projects = [...(await javascriptLanguage.detect(repository)), ...(await pythonLanguage.detect(repository))].sort(
    (a, b) => a.path.localeCompare(b.path) || a.language.localeCompare(b.language),
  );
  if (projects.length === 0) {
    output.err(
      `No project was found under ${repository}. Evidry looks for a package.json that names vitest or jest, ` +
        `and for a Python manifest that points to pytest. Nothing was written.`,
    );
    return 2;
  }
  const file = join(repository, SETTINGS_FILE);
  writeFileSync(file, settingsText(projects, context.env), { flag: 'wx' });
  output.out(`Wrote ${file}`);
  for (const p of projects) output.out(`  ${p.path}: ${p.language}, ${p.test_runner}`);
  const found = PROVIDERS.find((p) => context.env[p.variable]);
  output.out(found ? `Model: ${found.model} (${found.variable} is set).` : 'No model key was found: the file says how to add a model.');
  output.out('Look it over before running anything else.');
  return 0;
}
