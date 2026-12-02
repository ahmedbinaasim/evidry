// The whole path of a call, with recorded replies in place of a provider.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { hasConsent } from '../../src/model/consent.js';
import { ModelService, type ServiceOptions } from '../../src/model/service.js';
import { ConsentError, ModelConfigError, ModelError, SpendLimitError, type ModelCall } from '../../src/model/types.js';
import { parseSettings } from '../../src/settings.js';
import { folder } from '../runner/helpers.js';
import { fakeKey, scripted, settingsWith } from './helpers.js';

const call = (extra: Partial<ModelCall> = {}): ModelCall => ({
  purpose: 'rules', system: 'You write rules.', prompt: 'Requirement: totals are never negative.', maxOutputTokens: 1000, ...extra,
});

function service(script: ReturnType<typeof scripted>, { settings, ...options }: Omit<Partial<ServiceOptions>, 'settings'> & { settings?: string } = {}) {
  const root = folder();
  const sleeps: number[] = [];
  const asked: string[] = [];
  const made = new ModelService({
    repository: root,
    settings: settingsWith(settings),
    env: {},
    yesSend: true,
    transport: () => script.transport,
    sleep: async (ms) => void sleeps.push(ms),
    ...options,
  });
  return { root, made, sleeps, asked };
}

const logged = (root: string, run: ModelService) =>
  readFileSync(run.log.path, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

describe('a call to a model', () => {
  it('sends the request, counts what it used, and logs it', async () => {
    const script = scripted({ text: 'a rule', usage: { inputTokens: 2000, outputTokens: 400 } });
    const { root, made } = service(script);
    const reply = await made.call(call());
    expect(reply).toMatchObject({ text: 'a rule', costUsd: (2000 * 0.5 + 400 * 2.5) / 1_000_000, redactions: {} });
    expect(script.requests).toHaveLength(1);
    expect(script.requests[0]).toMatchObject({ system: 'You write rules.', maxOutputTokens: 1000 });
    expect(made.budget.spentUsd).toBeCloseTo(reply.costUsd, 12);
    expect(logged(root, made)).toEqual([
      expect.objectContaining({ purpose: 'rules', model: 'claude-haiku-5-5', outcome: 'reply', reply: 'a rule', attempt: 1 }),
    ]);
  });

  it('gives back an object when a schema was given', async () => {
    const script = scripted({ text: '{"n":1}', object: { n: 1 } });
    const { made } = service(script);
    const reply = await made.call(call({ schema: z.object({ n: z.number() }) }));
    expect(reply.object).toEqual({ n: 1 });
    expect(script.requests[0]!.schema).toBeDefined();
  });

  it('uses the checking model for a check', async () => {
    const made: string[] = [];
    const run = new ModelService({
      repository: folder(), env: {}, yesSend: true,
      settings: settingsWith('check_model: { provider: openai, name: gpt-4.1-mini }\n'),
      transport: (which) => (made.push(which), scripted({}).transport),
    });
    await run.call(call());
    await run.call(call({ model: 'check' }));
    expect(made).toEqual(['main', 'check']);
    expect(readFileSync(run.log.path, 'utf8')).toContain('"model":"gpt-4.1-mini"');
  });

  it('says so when there is no model in the settings', async () => {
    const run = new ModelService({
      repository: folder(), env: {}, yesSend: true, transport: () => scripted({}).transport,
      settings: parseSettings('projects:\n  - { path: ., language: python, test_runner: pytest }\n'),
    });
    await expect(run.call(call())).rejects.toThrow(ModelConfigError);
  });
});

describe('secrets', () => {
  it('are replaced before anything is sent, and the log shows what was sent', async () => {
    const key = fakeKey('sk-ant-api03-', 50);
    const mine = 'a-token-value-with-no-pattern-1234';
    const script = scripted({ text: `echo ${mine}` });
    const { root, made } = service(script, { env: { MY_SERVICE_TOKEN: mine, ANTHROPIC_API_KEY: key } });
    const reply = await made.call(call({ prompt: `code with ${key} and ${mine} in it` }));
    // Both are this machine's own secrets, so both are found by their exact values.
    expect(script.requests[0]!.prompt).toBe('code with [REDACTED:known-secret] and [REDACTED:known-secret] in it');
    expect(reply.redactions).toEqual({ 'known-secret': 2 });
    const text = readFileSync(made.log.path, 'utf8');
    expect(text).not.toContain(key);
    expect(text).not.toContain(mine);
    expect(text).toContain('[REDACTED:known-secret]');
    expect(root).toBeTruthy();
  });

  it('never appear in the request log when the key is only in the environment', async () => {
    const key = fakeKey('sk-ant-api03-', 50);
    const { root, made } = service(scripted({}), { env: { ANTHROPIC_API_KEY: key } });
    await made.call(call());
    for (const name of readdirSync(join(root, 'evidry', 'local', 'requests'))) {
      expect(readFileSync(join(root, 'evidry', 'local', 'requests', name), 'utf8')).not.toContain(key);
    }
  });
});

describe('the spending limit', () => {
  it('stops a call that might not fit before anything is sent or asked', async () => {
    const script = scripted({});
    const asked = vi.fn(async () => true);
    const { root, made } = service(script, { settings: 'spend_limit_usd: 0.001\n', yesSend: false, ask: asked });
    await expect(made.call(call({ maxOutputTokens: 8000 }))).rejects.toThrow(SpendLimitError);
    expect(script.requests).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    expect(existsSync(made.log.path)).toBe(false);
    expect(root).toBeTruthy();
  });

  it('lets calls through until the limit and then refuses, keeping what was done', async () => {
    // Each call really uses 2000 in and 4000 out: about $0.011. The limit is $0.03.
    const script = scripted({ usage: { inputTokens: 2000, outputTokens: 4000 } });
    const { made } = service(script, { settings: 'spend_limit_usd: 0.03\n' });
    await made.call(call({ maxOutputTokens: 4000 }));
    await made.call(call({ maxOutputTokens: 4000 }));
    await expect(made.call(call({ maxOutputTokens: 4000 }))).rejects.toThrow(/limit/);
    expect(script.requests).toHaveLength(2);
    expect(made.budget.spentUsd).toBeLessThanOrEqual(0.03);
    expect(made.budget.summary()).toMatch(/used/);
  });

  it('asks for a price, or a token limit, for a model it has no price for', async () => {
    const run = new ModelService({
      repository: folder(), env: {}, yesSend: true, transport: () => scripted({}).transport,
      settings: parseSettings('projects:\n  - { path: ., language: python, test_runner: pytest }\nmodel: { provider: openai-compatible, name: my-local, base_url: "http://127.0.0.1:1/v1" }\n'),
    });
    await expect(run.call(call())).rejects.toThrow(/No price is known for my-local/);
  });

  it('counts a call whose use was not reported at its estimate', async () => {
    const { made } = service(scripted({ usage: {} }));
    const reply = await made.call(call());
    expect(reply.costUsd).toBeGreaterThan(0);
    expect(made.budget.unreported).toBe(1);
  });

  it('counts a reply that could not be read, because it was paid for', async () => {
    const script = scripted(new ModelError('did not have the expected shape', 'bad-reply', { usage: { inputTokens: 1000, outputTokens: 500 } }));
    const { root, made } = service(script);
    await expect(made.call(call())).rejects.toThrow(/expected shape/);
    expect(made.budget.spentUsd).toBeCloseTo((1000 * 0.5 + 500 * 2.5) / 1_000_000, 12);
    expect(script.requests).toHaveLength(1);
    expect(logged(root, made)[0]).toMatchObject({ outcome: 'error', costUsd: expect.any(Number) });
  });
});

describe('permission to send', () => {
  it('is needed, and nothing is sent without it', async () => {
    const script = scripted({});
    const { made } = service(script, { yesSend: false });
    await expect(made.call(call())).rejects.toThrow(ConsentError);
    expect(script.requests).toEqual([]);
  });

  it('is asked once, then remembered for this repository', async () => {
    const script = scripted({});
    const asked = vi.fn(async () => true);
    const { root, made } = service(script, { yesSend: false, ask: asked });
    await made.call(call());
    await made.call(call());
    expect(asked).toHaveBeenCalledOnce();
    expect(hasConsent(root, { provider: 'anthropic', host: 'api.anthropic.com' })).toBe(true);
  });

  it('uses the address from the settings in what it asks', async () => {
    const questions: string[] = [];
    const { made } = service(scripted({}), {
      yesSend: false,
      ask: async (question) => (questions.push(question), true),
      settings: '',
    });
    await made.call(call());
    expect(questions[0]).toMatch(/api\.anthropic\.com/);
  });
});

describe('a provider that is busy or failing', () => {
  const limited = (ms?: number) => new ModelError('limited', 'rate-limit', { status: 429, retryAfterMs: ms });

  it('is tried again a few times, waiting as long as it asks, and a failed try costs nothing', async () => {
    const script = scripted(limited(250), limited(), { text: 'finally' });
    const { root, made, sleeps } = service(script);
    const reply = await made.call(call());
    expect(reply.text).toBe('finally');
    expect(script.requests).toHaveLength(3);
    expect(sleeps).toEqual([250, 2000]);
    expect(made.budget.spentUsd).toBeCloseTo(reply.costUsd, 12);
    expect(logged(root, made).map((l) => [l.attempt, l.outcome])).toEqual([[1, 'error'], [2, 'error'], [3, 'reply']]);
  });

  it('gives up after three tries and says why', async () => {
    const script = scripted(new ModelError('the provider had an error (500)', 'server', { status: 500 }));
    const { made } = service(script);
    await expect(made.call(call())).rejects.toThrow(/500/);
    expect(script.requests).toHaveLength(3);
    expect(made.budget.spentUsd).toBe(0);
  });

  it.each([
    { kind: 'auth', what: 'a wrong key' },
    { kind: 'too-long', what: 'a request that is too long' },
    { kind: 'other', what: 'a request the provider rejected' },
  ] as const)('is not tried again for $what', async ({ kind }) => {
    const script = scripted(new ModelError('no', kind, { status: 400 }));
    const { made } = service(script);
    await expect(made.call(call())).rejects.toThrow(ModelError);
    expect(script.requests).toHaveLength(1);
  });

  it('does not try again if, while it waited, another call used up what was left', async () => {
    // The limit is $0.012. The first call may cost up to about $0.010 and is told to wait;
    // meanwhile a second call really uses $0.011.
    const script = scripted(
      limited(),
      { usage: { inputTokens: 2000, outputTokens: 4000 } },
      { text: 'never sent' },
    );
    const holder: { made?: ModelService } = {};
    const { made } = service(script, {
      settings: 'spend_limit_usd: 0.012\n',
      sleep: async () => void (await holder.made!.call(call({ maxOutputTokens: 1000 }))),
    });
    holder.made = made;
    await expect(made.call(call({ maxOutputTokens: 4000 }))).rejects.toThrow(SpendLimitError);
    expect(script.requests).toHaveLength(2);
  });
});
