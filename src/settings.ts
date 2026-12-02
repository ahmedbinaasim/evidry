// Loads evidry.yaml (spec section 10). Every setting lives here; the file holds no secrets.
import { readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { parse, YAMLParseError } from 'yaml';
import { z } from 'zod';

export const SETTINGS_FILE = 'evidry.yaml';

/** Never copied or sent, whatever the settings say. `exclude` adds to this list. */
const SECRET_FILES = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  'id_rsa*',
  'id_ed25519*',
  '.npmrc',
  '.pypirc',
  '.netrc',
];

const RUNNERS = {
  typescript: ['vitest', 'jest'],
  javascript: ['vitest', 'jest'],
  python: ['pytest'],
} as const;

const text = z.string().min(1);
const count = z.number().int().positive();

const insideRepository = (path: string) =>
  !posix.isAbsolute(path) && !win32.isAbsolute(path) && !path.split(/[\\/]/).includes('..');

const project = z
  .strictObject({
    path: text.refine(insideRepository, 'must be a folder inside the repository'),
    language: z.enum(['typescript', 'javascript', 'python']),
    test_runner: z.enum(['vitest', 'jest', 'pytest']),
  })
  .superRefine(({ language, test_runner }, context) => {
    const runners: readonly string[] = RUNNERS[language];
    if (!runners.includes(test_runner)) {
      context.addIssue({
        code: 'custom',
        path: ['test_runner'],
        message: `${language} projects use ${runners.join(' or ')}`,
      });
    }
  });

const model = z
  .strictObject({
    provider: z.enum(['anthropic', 'openai', 'google', 'openai-compatible']),
    name: text,
    base_url: z.url({ protocol: /^https?$/ }).optional(),
    // The name of the environment variable that holds the key. The key itself is never in the file.
    api_key_env: z.string().regex(/^[A-Za-z_]\w*$/, 'must be a variable name').optional(),
  })
  .refine((value) => value.provider !== 'openai-compatible' || value.base_url !== undefined, {
    path: ['base_url'],
    message: 'is needed for openai-compatible',
  });

const price = z.strictObject({
  input_usd_per_million: z.number().nonnegative(),
  output_usd_per_million: z.number().nonnegative(),
});

const schema = z.strictObject({
  projects: z
    .array(project)
    .min(1)
    .superRefine((projects, context) => {
      const seen = new Set<string>();
      projects.forEach(({ path, language }, index) => {
        const key = `${posix.normalize(path.replaceAll('\\', '/')).replace(/\/$/, '')} ${language}`;
        if (seen.has(key)) {
          context.addIssue({ code: 'custom', path: [index], message: 'is listed twice' });
        }
        seen.add(key);
      });
    }),
  // No default: a model is never chosen for the user. Commands that call one require it.
  model: model.optional(),
  check_model: model.optional(),
  spend_limit_usd: z.number().positive().default(2),
  token_limit: count.optional(),
  prices: z.record(text, price).default({}),
  exclude: z.array(text).default([]),
  isolation: z.enum(['container', 'none']).default('container'),
  // YAML reads on and off as text; true and false are accepted too.
  network: z
    .preprocess((value) => (value === true ? 'on' : value === false ? 'off' : value), z.enum(['on', 'off']))
    .default('off'),
  env: z.array(z.string().regex(/^[A-Za-z_]\w*$/, 'must be a variable name')).default([]),
  image: text.optional(),
  test_timeout_seconds: count.default(60),
  memory_limit_mb: count.default(2048),
  repeat_runs: count.default(5),
  planted_bugs_per_function: count.default(20),
  keep_logs: z.number().int().nonnegative().default(20),
});

export type Settings = z.infer<typeof schema>;

export class SettingsError extends Error {
  constructor(readonly problems: string[]) {
    super(`${SETTINGS_FILE} cannot be used:\n${problems.map((p) => `  ${p}`).join('\n')}`);
    this.name = 'SettingsError';
  }
}

function describe(issue: z.core.$ZodIssue): string[] {
  const at = issue.path.map(String);
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) => `unknown setting: ${[...at, key].join('.')}`);
  }
  return [`${at.join('.') || 'the file'}: ${issue.message}`];
}

/** Reads the content of evidry.yaml. Throws a SettingsError listing every problem. */
export function parseSettings(content: string): Settings {
  let raw: unknown;
  try {
    raw = parse(content.replace(/^\uFEFF/, ''));
  } catch (error) {
    // Only the first line: the rest quotes the file.
    if (error instanceof YAMLParseError) {
      throw new SettingsError([error.message.split('\n')[0]!.replace(/:$/, '')]);
    }
    throw error;
  }

  const result = schema.safeParse(raw ?? {});
  if (!result.success) throw new SettingsError(result.error.issues.flatMap(describe));

  const settings = result.data;
  return {
    ...settings,
    check_model: settings.check_model ?? settings.model,
    exclude: [...new Set([...SECRET_FILES, ...settings.exclude])],
  };
}

/** Loads evidry.yaml from the top folder of a repository. */
export function loadSettings(root: string): Settings {
  let content: string;
  try {
    content = readFileSync(join(root, SETTINGS_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new SettingsError([`there is no ${SETTINGS_FILE} here; run \`evidry init\` to make one`]);
  }
  return parseSettings(content);
}
