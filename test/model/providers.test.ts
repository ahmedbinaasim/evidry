// The four kinds of provider, through the real library, against a local stand-in server.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { endpointOf, sdkTransport, toModelError } from '../../src/model/providers.js';
import { ModelService } from '../../src/model/service.js';
import { ModelConfigError, ModelError, type Transport } from '../../src/model/types.js';
import { parseSettings, type Settings } from '../../src/settings.js';
import { folder } from '../runner/helpers.js';
import { fakeKey } from './helpers.js';
import { startStandIn } from './standin.js';

type ModelSetting = NonNullable<Settings['model']>;

const KEY = fakeKey('test-key-', 40);
const PROMPT = 'List the rules. Secret-looking-code-xyz.';

const KINDS = [
  { kind: 'anthropic', model: { provider: 'anthropic', name: 'claude-haiku-5-5' }, env: { ANTHROPIC_API_KEY: KEY }, header: 'x-api-key', sent: KEY },
  { kind: 'openai', model: { provider: 'openai', name: 'gpt-4.1-mini' }, env: { OPENAI_API_KEY: KEY }, header: 'authorization', sent: `Bearer ${KEY}` },
  { kind: 'google', model: { provider: 'google', name: 'gemini-4-hydrogen' }, env: { GEMINI_API_KEY: KEY }, header: 'x-goog-api-key', sent: KEY },
  { kind: 'compatible', model: { provider: 'openai-compatible', name: 'local-model', api_key_env: 'MY_LOCAL_KEY' }, env: { MY_LOCAL_KEY: KEY }, header: 'authorization', sent: `Bearer ${KEY}` },
] as const;

const schema = z.object({ rules: z.array(z.object({ id: z.string(), text: z.string() })) });

let standIn: Awaited<ReturnType<typeof startStandIn>>;
const outside: string[] = [];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  standIn = await startStandIn();
  // Nothing may be contacted but the stand-in: no gateway, no telemetry.
  globalThis.fetch = ((input: Request | string | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== '127.0.0.1') {
      outside.push(url.origin);
      return Promise.reject(new Error(`blocked ${url.origin}`));
    }
    return realFetch(input, init);
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  standIn.close();
});

function transportFor(entry: (typeof KINDS)[number], scenario: string, base = standIn.url): Transport {
  const model = { ...entry.model, base_url: `${base}/${scenario}` } as ModelSetting;
  return sdkTransport(model, entry.env);
}
const ask = (transport: Transport, extra: { schema?: z.ZodType; signal?: AbortSignal } = {}) =>
  transport.send({ purpose: 'rules', system: 'You write rules.', prompt: PROMPT, maxOutputTokens: 321, signal: extra.signal ?? AbortSignal.timeout(10_000), schema: extra.schema });
const failure = async (promise: Promise<unknown>) => (await promise.then(() => undefined, (error: unknown) => error)) as ModelError;

describe.each(KINDS)('$kind', (entry) => {
  it('makes a call and reads the reply and what it used', async () => {
    const before = standIn.seen.length;
    const reply = await ask(transportFor(entry, 'ok'));
    expect(reply).toMatchObject({ text: 'ok', finishReason: 'stop', usage: { inputTokens: 1000, outputTokens: 200 } });
    const sent = standIn.seen[before]!;
    expect(sent.kind).toBe(entry.kind);
    const wire = JSON.stringify(sent.body);
    expect(wire).toContain(':321');
    expect(wire).toContain('You write rules.');
    expect(wire).toContain('Secret-looking-code-xyz');
  });

  it('sends the key in a header and nowhere else', async () => {
    const before = standIn.seen.length;
    await ask(transportFor(entry, 'ok'));
    const sent = standIn.seen[before]!;
    expect(sent.headers[entry.header]).toBe(entry.sent);
    expect(sent.path).not.toContain(KEY);
    expect(JSON.stringify(sent.body)).not.toContain(KEY);
  });

  it('reads a reply in a given shape', async () => {
    const reply = await ask(transportFor(entry, 'ok'), { schema });
    expect(reply.object).toEqual({ rules: [{ id: 'CHK-1', text: 'Totals are never negative.' }] });
    expect(JSON.stringify(standIn.seen.at(-1)!.body)).toContain('"rules"');
  });

  it.each(['bad-json', 'truncated'])('says a reply that does not fit the shape was paid for (%s)', async (scenario) => {
    const error = await failure(ask(transportFor(entry, scenario), { schema }));
    expect(error).toBeInstanceOf(ModelError);
    expect(error.kind).toBe('bad-reply');
    expect(error.details.usage?.outputTokens).toBe(200);
  });

  it('leaves what it used unknown when the provider says nothing', async () => {
    if (entry.kind === 'anthropic') {
      // Its answer always says; one that does not is not an Anthropic answer, and cannot be read.
      expect((await failure(ask(transportFor(entry, 'no-usage')))).kind).toBe('bad-reply');
      return;
    }
    const reply = await ask(transportFor(entry, 'no-usage'));
    expect(reply.usage.inputTokens).toBeUndefined();
    expect(reply.usage.outputTokens).toBeUndefined();
  });

  it.each([
    ['bad-key', 'auth', 401],
    ['rate-limit', 'rate-limit', 429],
    ['server-error', 'server', 500],
    ['too-long', 'too-long', 400],
  ])('names the kind of failure for %s, without the key or the prompt', async (scenario, kind, status) => {
    const before = standIn.seen.length;
    const error = await failure(ask(transportFor(entry, scenario)));
    expect(error).toBeInstanceOf(ModelError);
    expect(error).toMatchObject({ kind, details: expect.objectContaining({ status }) });
    expect(standIn.seen.length - before).toBe(1); // the library does not try again by itself
    const everything = JSON.stringify({ ...error, message: error.message, stack: error.stack });
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain('Secret-looking-code-xyz');
    if (scenario === 'rate-limit') expect(error.details.retryAfterMs).toBe(10);
  });

  it('reports a provider that cannot be reached', async () => {
    const error = await failure(ask(transportFor(entry, 'ok', 'http://127.0.0.1:9')));
    expect(error.kind).toBe('network');
    expect(error.retryable).toBe(true);
  });

  it('gives up on a provider that does not answer', async () => {
    const error = await failure(ask(transportFor(entry, 'slow'), { signal: AbortSignal.timeout(300) }));
    expect(error.kind).toBe('timeout');
  });
});

describe('where requests go', () => {
  it('only to the address in the settings, whatever the environment says', async () => {
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9/elsewhere';
    process.env.OPENAI_BASE_URL = 'http://127.0.0.1:9/elsewhere';
    try {
      for (const entry of KINDS) {
        const before = standIn.seen.length;
        await ask(transportFor(entry, 'ok'));
        expect(standIn.seen.length - before).toBe(1);
      }
    } finally {
      delete process.env.ANTHROPIC_BASE_URL;
      delete process.env.OPENAI_BASE_URL;
    }
  });

  it('never to anyone else: no gateway, no telemetry', () => {
    expect(outside).toEqual([]);
  });

  it('knows the address and key variable of each kind', () => {
    expect(endpointOf({ provider: 'anthropic', name: 'm' })).toEqual({ provider: 'anthropic', url: 'https://api.anthropic.com/v1', keyVariable: 'ANTHROPIC_API_KEY' });
    expect(endpointOf({ provider: 'openai', name: 'm' }).keyVariable).toBe('OPENAI_API_KEY');
    expect(endpointOf({ provider: 'google', name: 'm' }).keyVariable).toBe('GEMINI_API_KEY');
    expect(endpointOf({ provider: 'anthropic', name: 'm', base_url: 'https://proxy.example.com/v1', api_key_env: 'PROXY_KEY' })).toEqual({
      provider: 'anthropic', url: 'https://proxy.example.com/v1', keyVariable: 'PROXY_KEY',
    });
    expect(() => endpointOf({ provider: 'openai-compatible', name: 'm' })).toThrow(ModelConfigError);
  });
});

describe('keys', () => {
  it('are needed, and the error names the variable', () => {
    expect(() => sdkTransport({ provider: 'anthropic', name: 'm' }, {})).toThrow(/ANTHROPIC_API_KEY is not set/);
    expect(() => sdkTransport({ provider: 'openai-compatible', name: 'm', base_url: 'http://127.0.0.1:1/v1', api_key_env: 'NOPE' }, {})).toThrow(/NOPE is not set/);
  });

  it('are not needed by a local server that has none', () => {
    expect(() => sdkTransport({ provider: 'openai-compatible', name: 'm', base_url: 'http://127.0.0.1:1/v1' }, {})).not.toThrow();
  });
});

describe('errors', () => {
  it('pass an error that is already one of Evidry’s', () => {
    const error = new ModelError('x', 'auth');
    expect(toModelError(error)).toBe(error);
  });

  it('describe anything else without repeating what it says about the request', () => {
    const error = toModelError(new Error(`failed with ${KEY} in it`), [KEY]);
    expect(error.kind).toBe('other');
    expect(error.message).not.toContain(KEY);
  });
});

describe('a whole call through the library', () => {
  it('works with the service: redaction, limit, consent flag, log', async () => {
    const root = folder();
    const settings = parseSettings(
      `projects:\n  - { path: ., language: python, test_runner: pytest }\nmodel: { provider: anthropic, name: claude-haiku-5-5, base_url: "${standIn.url}/ok" }\n`,
    );
    const service = new ModelService({ repository: root, settings, env: { ANTHROPIC_API_KEY: KEY }, yesSend: true });
    const reply = await service.call({
      purpose: 'rules', system: 'You write rules.', prompt: `Code that holds ${KEY}.`, maxOutputTokens: 500, schema,
    });
    expect(reply.object).toEqual({ rules: [{ id: 'CHK-1', text: 'Totals are never negative.' }] });
    expect(reply.costUsd).toBeCloseTo((1000 * 0.5 + 200 * 2.5) / 1_000_000, 12);
    const sent = JSON.stringify(standIn.seen.at(-1)!.body);
    expect(sent).not.toContain(KEY);
    expect(sent).toContain('[REDACTED:known-secret]');
    expect(readFileSync(service.log.path, 'utf8')).not.toContain(KEY);
    expect(outside).toEqual([]);
  });
});
