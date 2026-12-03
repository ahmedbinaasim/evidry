// Record and replay: a run that repeats with no model call.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  recordingsFromEnv, recordTransport, ReplayMiss, replayTransport, requestKey,
} from '../../src/model/recording.js';
import { ModelService } from '../../src/model/service.js';
import { ModelError, type Transport, type TransportRequest } from '../../src/model/types.js';
import { folder } from '../runner/helpers.js';
import { fakeKey, scripted, settingsWith } from './helpers.js';

const identity = { provider: 'anthropic', model: 'claude-haiku-5-5' };
const request = (extra: Partial<TransportRequest> = {}): TransportRequest => ({
  purpose: 'rules', system: 'You write rules.', prompt: 'Requirement: totals are never negative.',
  maxOutputTokens: 1000, signal: AbortSignal.timeout(10_000), ...extra,
});
const file = () => join(folder(), 'recordings', 'run.json');

/** A real-looking provider that counts how often it is asked. */
function provider(...texts: string[]) {
  let calls = 0;
  const transport: Transport = {
    async send() {
      const text = texts[Math.min(calls++, texts.length - 1)]!;
      return { text, usage: { inputTokens: 1000 + calls, outputTokens: 200 }, finishReason: 'stop' };
    },
  };
  return { transport, calls: () => calls };
}

describe('the key of a request', () => {
  const key = (extra: Partial<TransportRequest> = {}, who = identity) => requestKey(who, request(extra));

  it('is the same for the same request, however often and on whatever system', () => {
    expect(key()).toBe(key());
    expect(key()).toMatch(/^[0-9a-f]{24}$/);
    expect(key({ prompt: 'a\r\nb\r\nc' })).toBe(key({ prompt: 'a\nb\nc' }));
    expect(key({ system: 'x\r\ny' })).toBe(key({ system: 'x\ny' }));
  });

  it.each([
    ['the prompt', { prompt: 'Requirement: totals may be negative.' }],
    ['the instructions', { system: 'You write test cases.' }],
    ['how much may be written', { maxOutputTokens: 999 }],
    ['the shape asked for', { schema: z.object({ rules: z.array(z.string()) }) }],
  ])('changes with %s', (_name, change) => {
    expect(key(change)).not.toBe(key());
  });

  it('changes with the model and the provider, and not with what the call is for or its time limit', () => {
    expect(key({}, { ...identity, model: 'claude-opus-5-5' })).not.toBe(key());
    expect(key({}, { provider: 'openai', model: identity.model })).not.toBe(key());
    expect(key({ purpose: 'cases', signal: AbortSignal.timeout(1) })).toBe(key());
  });

  it('can leave out what differs from run to run', () => {
    const normalize = (text: string) => text.replace(/\/tmp\/run-\w+/g, '<run>');
    const make = (path: string) => requestKey(identity, request({ prompt: `see ${path}/a.ts` }), { normalize });
    expect(make('/tmp/run-abc123')).toBe(make('/tmp/run-zzz999'));
    expect(make('/tmp/run-abc123')).not.toBe(make('/home/run-abc123'));
  });

  it('tells two shapes apart by what they say', () => {
    const a = z.object({ n: z.number() });
    const b = z.object({ n: z.string() });
    expect(key({ schema: a })).toBe(key({ schema: z.object({ n: z.number() }) }));
    expect(key({ schema: a })).not.toBe(key({ schema: b }));
  });
});

describe('recording and replaying', () => {
  it('plays back every reply with no call to a provider', async () => {
    const path = file();
    const real = provider('first answer', 'second answer');
    const recording = recordTransport(path, identity, real.transport);
    const first = await recording.send(request());
    const second = await recording.send(request({ prompt: 'another question' }));
    expect(real.calls()).toBe(2);

    const replay = replayTransport(path, identity);
    expect(replay.offline).toBe(true);
    expect(await replay.send(request())).toEqual(first);
    expect(await replay.send(request({ prompt: 'another question' }))).toEqual(second);
    expect(real.calls()).toBe(2);
  });

  it('keeps what a provider said it used, and the shape of an object reply', async () => {
    const path = file();
    const inner: Transport = {
      async send() {
        return { text: '{"n":1}', object: { n: 1, nested: [1, 2] }, usage: { inputTokens: 123, outputTokens: 45 }, finishReason: 'stop' };
      },
    };
    await recordTransport(path, identity, inner).send(request({ schema: z.object({ n: z.number() }) }));
    const replayed = await replayTransport(path, identity).send(request({ schema: z.object({ n: z.number() }) }));
    expect(replayed).toEqual({ text: '{"n":1}', object: { n: 1, nested: [1, 2] }, usage: { inputTokens: 123, outputTokens: 45 }, finishReason: 'stop' });
  });

  it('replays the replies of one request in the order they were recorded, and says when it is asked too often', async () => {
    const path = file();
    const real = provider('one', 'two');
    const recording = recordTransport(path, identity, real.transport);
    await recording.send(request());
    await recording.send(request());
    const replay = replayTransport(path, identity);
    expect((await replay.send(request())).text).toBe('one');
    expect((await replay.send(request())).text).toBe('two');
    await expect(replay.send(request())).rejects.toThrow(/recorded 2 time\(s\) and was made 3 times/);
  });

  it('gives each replay its own count, and its own copy of the replies', async () => {
    const path = file();
    await recordTransport(path, identity, provider('x').transport).send(request());
    const one = await replayTransport(path, identity).send(request());
    one.text = 'changed by the caller';
    expect((await replayTransport(path, identity).send(request())).text).toBe('x');
  });

  it('does not record a call that failed', async () => {
    const path = file();
    const failing: Transport = { async send() { throw new ModelError('busy', 'rate-limit'); } };
    await expect(recordTransport(path, identity, failing).send(request())).rejects.toThrow(/busy/);
    expect(existsSync(path)).toBe(false);
  });

  it('writes the file after each reply, so an interrupted recording keeps what it got', async () => {
    const path = file();
    const recording = recordTransport(path, identity, provider('a', 'b').transport);
    await recording.send(request());
    expect(JSON.parse(readFileSync(path, 'utf8')).recordings).toHaveLength(1);
    await recording.send(request({ prompt: 'other' }));
    expect(JSON.parse(readFileSync(path, 'utf8')).recordings).toHaveLength(2);
  });

  it('starts a new file rather than adding to an old one', async () => {
    const path = file();
    await recordTransport(path, identity, provider('old').transport).send(request({ prompt: 'old question' }));
    await recordTransport(path, identity, provider('new').transport).send(request({ prompt: 'new question' }));
    const { recordings } = JSON.parse(readFileSync(path, 'utf8')) as { recordings: { request: { prompt: string } }[] };
    expect(recordings.map((r) => r.request.prompt)).toEqual(['new question']);
  });
});

describe('a request that was not recorded', () => {
  it('fails, says what to do, never reaches a provider, and never shows the prompt', async () => {
    const path = file();
    await recordTransport(path, identity, provider('x').transport).send(request());
    const replay = replayTransport(path, identity);
    const miss = replay.send(request({ prompt: 'a changed prompt with private code' }));
    await expect(miss).rejects.toBeInstanceOf(ReplayMiss);
    await expect(miss).rejects.toThrow(/No reply was recorded for this request \(rules to anthropic\/claude-haiku-5-5/);
    await expect(miss).rejects.toThrow(/EVIDRY_RECORD=/);
    await expect(miss).rejects.not.toThrow(/private code/);
  });

  it('is a miss for another model, too', async () => {
    const path = file();
    await recordTransport(path, identity, provider('x').transport).send(request());
    await expect(replayTransport(path, { ...identity, model: 'claude-opus-5-5' }).send(request())).rejects.toBeInstanceOf(ReplayMiss);
  });

  const written = (text: string) => join(folder({ 'recording.json': text }), 'recording.json');

  it.each([
    ['a missing file', () => join(folder(), 'nothing.json'), /no recording at/],
    ['text that is not JSON', () => written('{ nope'), /not valid JSON/],
    ['another format', () => written(JSON.stringify({ version: 99, recordings: [] })), /another format \(version 99\)/],
  ])('is explained for %s', (_name, make, message) => {
    expect(() => replayTransport(make(), identity)).toThrow(message);
  });
});

describe('asking for a recording through the environment', () => {
  it('reads EVIDRY_REPLAY and EVIDRY_RECORD, and refuses both at once', () => {
    expect(recordingsFromEnv({})).toBeUndefined();
    expect(recordingsFromEnv({ EVIDRY_REPLAY: 'a.json' })).toEqual({ file: 'a.json', mode: 'replay' });
    expect(recordingsFromEnv({ EVIDRY_RECORD: 'b.json' })).toEqual({ file: 'b.json', mode: 'record' });
    expect(() => recordingsFromEnv({ EVIDRY_REPLAY: 'a', EVIDRY_RECORD: 'b' })).toThrow(/choose one/);
  });
});

describe('a run with recorded replies', () => {
  const call = (prompt = 'Requirement: totals are never negative.') => ({
    purpose: 'rules' as const, system: 'You write rules.', prompt, maxOutputTokens: 800, schema: z.object({ rules: z.array(z.string()) }),
  });

  /** Records with a stand-in for a real provider, as a developer would with a real one. */
  async function record(path: string, prompts: string[]) {
    const real = scripted({ text: '{"rules":["R"]}', object: { rules: ['R'] }, usage: { inputTokens: 500, outputTokens: 100 } });
    const service = new ModelService({
      repository: folder(), env: {}, yesSend: true, settings: settingsWith(),
      transport: () => recordTransport(path, identity, real.transport),
    });
    const replies = [];
    for (const prompt of prompts) replies.push(await service.call(call(prompt)));
    return { replies, calls: real.requests.length };
  }

  it('repeats with no call to a provider, the same replies and the same cost', async () => {
    const path = file();
    const recorded = await record(path, ['one', 'two']);
    expect(recorded.calls).toBe(2);

    const blocked = vi.fn(() => Promise.reject(new Error('no network in a replay')));
    const realFetch = globalThis.fetch;
    globalThis.fetch = blocked as unknown as typeof fetch;
    try {
      const service = new ModelService({ repository: folder(), env: {}, settings: settingsWith(), recordings: { file: path, mode: 'replay' } });
      const again = [await service.call(call('one')), await service.call(call('two'))];
      expect(again.map((r) => [r.object, r.costUsd])).toEqual(recorded.replies.map((r) => [r.object, r.costUsd]));
      expect(blocked).not.toHaveBeenCalled();
      expect(service.budget.spentUsd).toBeCloseTo(recorded.replies[0]!.costUsd * 2, 12);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('needs no key and no permission to replay, because nothing is sent', async () => {
    const path = file();
    await record(path, ['one']);
    const asked = vi.fn(async () => true);
    const service = new ModelService({
      repository: folder(), env: {}, settings: settingsWith(), ask: asked, recordings: { file: path, mode: 'replay' },
    });
    await expect(service.call(call('one'))).resolves.toMatchObject({ object: { rules: ['R'] } });
    expect(asked).not.toHaveBeenCalled();
  });

  it('still counts the cost, and still stops at the spending limit', async () => {
    const path = file();
    await record(path, ['one']);
    const service = new ModelService({
      repository: folder(), env: {}, settings: settingsWith('spend_limit_usd: 0.0000001\n'), recordings: { file: path, mode: 'replay' },
    });
    await expect(service.call(call('one'))).rejects.toThrow(/limit/);
  });

  it('fails when what is asked has changed, instead of calling a provider', async () => {
    const path = file();
    await record(path, ['one']);
    const service = new ModelService({ repository: folder(), env: {}, settings: settingsWith(), recordings: { file: path, mode: 'replay' } });
    await expect(service.call(call('something else'))).rejects.toThrow(/record it again/);
  });

  it('is asked for by EVIDRY_REPLAY', async () => {
    const path = file();
    await record(path, ['one']);
    const service = new ModelService({ repository: folder(), env: { EVIDRY_REPLAY: path }, settings: settingsWith() });
    await expect(service.call(call('one'))).resolves.toMatchObject({ object: { rules: ['R'] } });
  });

  it('holds no secret when the request had one', async () => {
    const key = fakeKey('sk-ant-api03-', 50);
    const path = file();
    const real = scripted({});
    const service = new ModelService({
      repository: folder(), env: { ANTHROPIC_API_KEY: key }, yesSend: true, settings: settingsWith(),
      transport: () => recordTransport(path, identity, real.transport),
    });
    await service.call(call(`code with ${key} in it`));
    expect(readFileSync(path, 'utf8')).not.toContain(key);
    expect(readFileSync(path, 'utf8')).toContain('[REDACTED:known-secret]');
  });
});
