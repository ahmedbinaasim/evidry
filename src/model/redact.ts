// Secrets in text that is about to be sent (spec section 12). They are replaced with placeholders
// that say what kind of secret was there. This works by patterns, so it is incomplete: a secret
// that looks like nothing in particular will not be found. The files that usually hold secrets
// are left out altogether, which is the stronger protection.

export interface Redaction {
  text: string;
  /** How many were replaced, by kind. */
  found: Record<string, number>;
}

const placeholder = (kind: string) => `[REDACTED:${kind}]`;

/** Whole secrets: what is matched is replaced. */
const WHOLE: [kind: string, pattern: RegExp][] = [
  ['private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g],
  ['anthropic-key', /sk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openai-key', /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g],
  ['google-key', /AIza[0-9A-Za-z_-]{35}/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/g],
  ['aws-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['stripe-key', /\b[sr]k_(?:live|test)_[0-9a-zA-Z]{20,}/g],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
];

/** Part of a match is kept (the words around the secret), and only the secret is replaced. */
const PARTS: [kind: string, pattern: RegExp, replace: (...groups: string[]) => string][] = [
  // https://user:password@host
  ['password-in-url', /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]{3,})(@)/gi, (a, _b, c) => `${a}${placeholder('password-in-url')}${c}`],
  // Authorization: Bearer abc...
  ['bearer-token', /(\bBearer\s+)([A-Za-z0-9._~+/=-]{20,})/g, (a) => `${a}${placeholder('bearer-token')}`],
  // password = "value", "api_key": 'value': only text in quotes, so that code such as
  // `password = read_password()` is left alone.
  [
    'secret-assignment',
    /(\b[\w.-]*(?:password|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|credential)[\w.-]*["']?\s*[:=]\s*)(["'])([^"'\s]{8,})\2/gi,
    (a, quote) => `${a}${quote}${placeholder('secret-assignment')}${quote}`,
  ],
  // A line of a .env file: SOME_SECRET=value
  [
    'env-line',
    /^([ \t]*(?:export[ \t]+)?[A-Z][A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIALS?)[A-Z0-9_]*=)([^\s#"'][^\s#]{7,})/gm,
    (a) => `${a}${placeholder('env-line')}`,
  ],
];

/** Environment variables whose names say they hold a secret. */
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/i;

/**
 * The values of this machine's own secret variables, to be found in text word for word. Short
 * values are left out, as they would match all kinds of ordinary text.
 */
export function secretValues(env: Record<string, string | undefined> = process.env, extra: string[] = []): string[] {
  const names = new Set(extra.map((name) => name.toUpperCase()));
  return [
    ...new Set(
      Object.entries(env).flatMap(([name, value]) =>
        value && value.length >= 12 && (SECRET_NAME.test(name) || names.has(name.toUpperCase())) ? [value] : [],
      ),
    ),
  ].sort((a, b) => b.length - a.length);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redact(text: string, values: readonly string[] = []): Redaction {
  const found: Record<string, number> = {};
  const count = (kind: string, n = 1) => (found[kind] = (found[kind] ?? 0) + n);
  let result = text;

  for (const value of values) {
    if (!result.includes(value)) continue;
    result = result.replace(new RegExp(escape(value), 'g'), () => {
      count('known-secret');
      return placeholder('known-secret');
    });
  }
  for (const [kind, pattern] of WHOLE) {
    result = result.replace(pattern, () => {
      count(kind);
      return placeholder(kind);
    });
  }
  for (const [kind, pattern, replace] of PARTS) {
    result = result.replace(pattern, (...match) => {
      count(kind);
      return replace(...(match.slice(1) as string[]));
    });
  }
  return { text: result, found };
}

/** For error messages and the like: text with secrets removed and a limit on its length. */
export function safeText(text: string, limit = 300, values: readonly string[] = []): string {
  const clean = redact(text, values).text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}
