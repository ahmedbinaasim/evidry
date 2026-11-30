// T05 throwaway: the library against local stand-ins. No keys, nothing leaves the machine.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import { disallowed } from '../../scripts/check-licenses.mjs';
import { KINDS } from './providers.mjs';
import { startStandIn } from './standin.mjs';

globalThis.AI_SDK_LOG_WARNINGS = false;

// Record every address the process tries to reach, and refuse anything that is not local.
const realFetch = globalThis.fetch;
const outside = [];
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== '127.0.0.1') {
    outside.push(url.origin);
    return Promise.reject(new Error(`blocked ${url.origin}`));
  }
  return realFetch(input, init);
};

const MODELS = { anthropic: 'claude-haiku-5-5', openai: 'gpt-4.1-mini', google: 'gemini-2.5-flash', compatible: 'local-model' };
const schema = z.object({ rules: z.array(z.object({ id: z.string(), text: z.string() })) });
const standIn = await startStandIn();

const modelFor = (kind, scenario, options) =>
  KINDS[kind](`${standIn.url}/${scenario}`, 'test-key-123', MODELS[kind], options);

async function call(kind, scenario, extra = {}, options) {
  const before = standIn.requests.length;
  const outcome = {};
  try {
    const result = await generateText({
      model: modelFor(kind, scenario, options),
      instructions: 'You write rules.',
      prompt: 'List the rules.',
      maxOutputTokens: 321,
      maxRetries: 0,
      ...extra,
    });
    outcome.finishReason = result.finishReason;
    outcome.usage = result.usage;
    outcome.text = result.text;
    if (extra.output) outcome.object = result.output;
  } catch (error) {
    outcome.error = error.constructor.name;
    outcome.status = error.statusCode ?? error.lastError?.statusCode;
    outcome.retryable = error.isRetryable;
    outcome.message = String(error.message).slice(0, 120);
    outcome.errorUsage = error.usage;
    outcome.leaksKey = JSON.stringify({ ...error, message: error.message }).includes('test-key-123');
  }
  outcome.requests = standIn.requests.slice(before);
  return outcome;
}

const results = {};
const checks = [];
const check = (kind, name, passed, detail) => checks.push({ kind, name, passed: Boolean(passed), detail });

for (const kind of Object.keys(KINDS)) {
  const text = await call(kind, 'ok');
  const sent = text.requests[0];
  const wire = JSON.stringify(sent?.body);
  check(kind, 'text call', text.text === 'ok' && text.finishReason === 'stop', text.error ?? text.finishReason);
  check(kind, 'output token cap is sent', wire?.includes(':321'), wire?.slice(0, 160));
  check(kind, 'instructions are sent', wire?.includes('You write rules.'));
  check(kind, 'key only in a header', sent && !sent.path.includes('test-key') && !wire.includes('test-key'));
  const u = text.usage ?? {};
  check(kind, 'input tokens include cached', u.inputTokens === 1000 && u.inputTokenDetails?.cacheReadTokens === 600,
    `${u.inputTokens} in, ${u.inputTokenDetails?.cacheReadTokens} cached`);
  check(kind, 'output tokens include reasoning', u.outputTokens === 200, `${u.outputTokens} out, ${u.outputTokenDetails?.reasoningTokens} reasoning`);

  const structured = await call(kind, 'ok', { output: Output.object({ schema }) });
  check(kind, 'structured output parsed', structured.object?.rules?.[0]?.id === 'CHK-1', structured.error);
  check(kind, 'schema is sent', JSON.stringify(structured.requests[0]?.body).includes('"rules"'));

  const bad = await call(kind, 'bad-json', { output: Output.object({ schema }) });
  check(kind, 'unparsable reply raises, with usage', bad.error && bad.errorUsage?.outputTokens === 200,
    `${bad.error}, usage ${JSON.stringify(bad.errorUsage)?.slice(0, 80)}`);

  const truncated = await call(kind, 'truncated');
  check(kind, 'truncation is reported', truncated.finishReason === 'length', truncated.error ?? truncated.finishReason);

  // The same, when the truncated reply was meant to be structured.
  const cut = await call(kind, 'truncated', { output: Output.object({ schema }) });
  results[`${kind}: truncated structured reply`] = cut.error
    ? `${cut.error}, usage ${cut.errorUsage ? 'on the error' : 'LOST'}`
    : `returned, finishReason ${cut.finishReason}`;

  const silent = await call(kind, 'no-usage');
  check(kind, 'missing usage is not reported as zero',
    silent.usage?.inputTokens === undefined && silent.usage?.outputTokens === undefined,
    silent.error ?? `${silent.usage?.inputTokens} in, ${silent.usage?.outputTokens} out`);

  for (const [scenario, status] of [['bad-key', 401], ['rate-limit', 429], ['server-error', 500], ['too-long', 400]]) {
    const failed = await call(kind, scenario);
    check(kind, `${scenario}: status ${status}, one request`, failed.status === status && failed.requests.length === 1,
      `${failed.error} ${failed.status} retryable=${failed.retryable} requests=${failed.requests.length} "${failed.message}"`);
    check(kind, `${scenario}: key not in the error`, failed.leaksKey === false);
  }

  const retried = await call(kind, 'rate-limit', { maxRetries: undefined });
  results[`${kind}: requests for one rate-limited call with default retries`] = retried.requests.length;

  const notJson = await call(kind, 'not-json');
  check(kind, 'a non-JSON reply raises', notJson.error, notJson.error);

  const slow = await call(kind, 'slow', { abortSignal: AbortSignal.timeout(300) });
  check(kind, 'a time limit stops the call', slow.error, slow.error);
}

// The compatible kind without being told the server supports schemas.
const loose = await call('compatible', 'ok', { output: Output.object({ schema }) }, {});
results['compatible without supportsStructuredOutputs: schema sent'] =
  JSON.stringify(loose.requests[0]?.body.response_format ?? null).includes('"rules"');

check('all', 'nothing contacted outside this machine', outside.length === 0, outside.join(' '));

// Traps to avoid. Both are observed here, with the outside request refused.
process.env.AI_GATEWAY_API_KEY = 'test-key-123';
try {
  await generateText({ model: 'anthropic/claude-haiku-5-5', prompt: 'x', maxRetries: 0 });
} catch { /* refused */ }
results['a model given as plain text goes to'] = outside.at(-1) ?? null;

process.env.ANTHROPIC_BASE_URL = `${standIn.url}/ok/from-environment`;
const { createAnthropic } = await import('@ai-sdk/anthropic');
const seen = standIn.requests.length;
await generateText({ model: createAnthropic({ apiKey: 'x' })('claude-haiku-5-5'), prompt: 'x', maxRetries: 0 }).catch(() => {});
results['without an explicit baseURL, ANTHROPIC_BASE_URL redirects the request'] =
  standIn.requests.slice(seen).some((r) => r.path.includes('from-environment'));

standIn.close();

const lock = JSON.parse(readFileSync(new URL('./package-lock.json', import.meta.url), 'utf8'));
results['packages installed'] = Object.keys(lock.packages).filter(Boolean).length;
results['licences that need a decision'] = disallowed(lock);

const report = { system: process.platform, node: process.versions.node, results, checks };
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(new URL(`./results/${process.platform}-node${process.versions.node.split('.')[0]}.json`, import.meta.url),
  `${JSON.stringify(report, null, 2)}\n`);

for (const c of checks) console.log(`${c.passed ? 'pass' : 'FAIL'}  ${c.kind.padEnd(10)} ${c.name}${c.passed ? '' : `  <- ${c.detail}`}`);
console.log(JSON.stringify(results, null, 2));
console.log(`${checks.filter((c) => c.passed).length}/${checks.length} checks passed`);
