import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { filesBelow } from '../../src/plugins/javascript/project.js';
import { redact, safeText, secretValues } from '../../src/model/redact.js';
import { fakeKey } from './helpers.js';

describe('replacing secrets', () => {
  const cases: [string, string, string][] = [
    ['an Anthropic key', fakeKey('sk-ant-api03-', 50), 'anthropic-key'],
    ['an OpenAI key', fakeKey('sk-proj-', 50), 'openai-key'],
    ['a Google key', fakeKey('AIza', 35), 'google-key'],
    ['a GitHub token', fakeKey('ghp_', 40), 'github-token'],
    ['an AWS key', `AKIA${'Q7W3E9R2T5Y8U1I4'}`, 'aws-key'],
    ['a Slack token', fakeKey('xoxb-', 40), 'slack-token'],
    ['a Stripe key', fakeKey('sk_live_', 40), 'stripe-key'],
    ['a JWT', `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.${'c'.repeat(20)}`, 'jwt'],
    ['a private key', '-----BEGIN RSA PRIVATE KEY-----\nMIIB\nabc\n-----END RSA PRIVATE KEY-----', 'private-key'],
  ];

  it.each(cases)('finds %s', (_name, secret, kind) => {
    const { text, found } = redact(`before ${secret} after`);
    expect(text).toBe(`before [REDACTED:${kind}] after`);
    expect(found).toEqual({ [kind]: 1 });
  });

  it('keeps the words around a secret in a URL, a header or an assignment', () => {
    const input = [
      'DATABASE_URL = "postgres://admin:hunter2hunter2@db.example.com/shop"',
      'headers = { Authorization: `Bearer ${"abcdefghijklmnopqrstuvwxyz1234"}` }',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz1234',
      'const api_key = "abcdefgh12345678";',
      'config = {"password": "correct-horse-battery"}',
      'STRIPE_SECRET=abcdefgh12345678',
    ].join('\n');
    const { text, found } = redact(input);
    expect(text).toContain('postgres://admin:[REDACTED:password-in-url]@db.example.com/shop');
    expect(text).toContain('Authorization: Bearer [REDACTED:bearer-token]');
    expect(text).toContain('const api_key = "[REDACTED:secret-assignment]";');
    expect(text).toContain('"password": "[REDACTED:secret-assignment]"');
    expect(text).toContain('STRIPE_SECRET=[REDACTED:env-line]');
    expect(Object.keys(found).sort()).toEqual(['bearer-token', 'env-line', 'password-in-url', 'secret-assignment']);
    expect(text).not.toMatch(/hunter2|correct-horse|abcdefgh12345678/);
  });

  it('leaves ordinary code that only mentions these words alone', () => {
    const code = [
      'password = read_password()',
      'const token: string = next();',
      'def get_secret(name): return vault[name]',
      'api_key = os.environ["API_KEY"]',
      'if (!token) throw new Error("token missing")',
      'const apiKey = process.env.ANTHROPIC_API_KEY;',
      'password: str',
      'result = sk_name + short',
    ].join('\n');
    expect(redact(code)).toEqual({ text: code, found: {} });
  });

  it('finds the exact values of this machine’s own secret variables, wherever they appear', () => {
    const value = 'plain-looking-value-no-pattern-xyz';
    const env = { MY_SERVICE_TOKEN: value, EDITOR: 'vim', SHORT_SECRET: 'abc', PLAIN: value + 'other' };
    const values = secretValues(env);
    expect(values).toEqual([value]);
    const { text, found } = redact(`call(${value}) and ${value}`, values);
    expect(text).toBe('call([REDACTED:known-secret]) and [REDACTED:known-secret]');
    expect(found).toEqual({ 'known-secret': 2 });
  });

  it('also finds a key whose variable has an unusual name that was given', () => {
    const values = secretValues({ MY_CUSTOM_NAME: 'a-value-that-is-long-enough' }, ['my_custom_name']);
    expect(values).toEqual(['a-value-that-is-long-enough']);
  });

  it('does nothing twice', () => {
    const once = redact(`x ${fakeKey('sk-ant-api03-', 50)} y`).text;
    expect(redact(once)).toEqual({ text: once, found: {} });
  });

  it('makes error text safe and short', () => {
    const key = fakeKey('sk-ant-api03-', 50);
    const text = safeText(`Bad key ${key}\n\n${'x'.repeat(500)}`, 100);
    expect(text).not.toContain(key);
    expect(text.length).toBeLessThanOrEqual(101);
    expect(text).not.toContain('\n');
  });

  it('finds nothing in the sample projects’ own code', () => {
    const samples = fileURLToPath(new URL('../../samples/repo/', import.meta.url));
    const files = filesBelow(samples).filter((f) => /\.(ts|js|py|md|ya?ml)$/.test(f) && !f.includes('package-lock'));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) expect(redact(readFileSync(join(samples, file), 'utf8')).found, file).toEqual({});
  });
});
