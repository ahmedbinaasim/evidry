// What a test may see of the user's environment (spec section 11).
import { join } from 'node:path';
import { RunnerError } from './errors.js';

export const MODEL_KEY_VARIABLES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
];

/** What programs need in order to start at all. None of these should hold a secret. */
const BASIC = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
];

type Variables = Record<string, string | undefined>;

/** Names a user listed in `env` that hold a model key, including the one `api_key_env` names. */
export function refuseModelKeys(names: readonly string[], also: readonly (string | undefined)[] = []): void {
  const keys = [...MODEL_KEY_VARIABLES, ...also.filter((name): name is string => name !== undefined)].map((name) =>
    name.toUpperCase(),
  );
  const key = names.find((name) => keys.includes(name.toUpperCase()));
  if (key) throw new RunnerError(`${key} is a model key. Tests never see it; remove it from env.`);
}

/** The named variables that are set. Windows ignores the case of names, and so does this. */
function pick(host: Variables, names: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {};
  const byUpper = new Map(Object.keys(host).map((name) => [name.toUpperCase(), name]));
  for (const name of names) {
    const actual = process.platform === 'win32' ? byUpper.get(name.toUpperCase()) : name;
    const value = actual === undefined ? undefined : host[actual];
    if (value !== undefined) found[name] = value;
  }
  return found;
}

/** The variables the user listed in `env`, with their values from the host. */
export function allowedVariables(env: readonly string[], host: Variables = process.env) {
  refuseModelKeys(env);
  return pick(host, env);
}

/** The whole environment of a test run without a container. */
export function testEnvironment(
  folders: { home: string; temp: string },
  env: readonly string[],
  extra: Record<string, string> = {},
  host: Variables = process.env,
): Record<string, string> {
  refuseModelKeys(Object.keys(extra));
  const { home, temp } = folders;
  return {
    ...pick(host, BASIC),
    // An empty home keeps tests away from the user's configuration and saved sign-ins.
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    CI: 'true',
    PYTHONDONTWRITEBYTECODE: '1',
    ...allowedVariables(env, host),
    ...extra,
  };
}
