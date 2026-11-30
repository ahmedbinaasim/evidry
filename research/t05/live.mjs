// T05 throwaway: the same questions against the real providers. Costs a few small calls each.
// Keys are read from your environment, sent only to that provider, and never printed or saved.
//
//   Anthropic:          ANTHROPIC_API_KEY   (EVIDRY_ANTHROPIC_MODEL, default claude-haiku-5-5)
//   OpenAI:             OPENAI_API_KEY      and EVIDRY_OPENAI_MODEL
//   Google Gemini:      GEMINI_API_KEY      and EVIDRY_GOOGLE_MODEL
//   OpenAI-compatible:  EVIDRY_COMPATIBLE_URL and EVIDRY_COMPATIBLE_MODEL (EVIDRY_COMPATIBLE_KEY if needed)
import { writeFileSync, mkdirSync } from 'node:fs';
import { generateText, Output } from 'ai';
import { z } from 'zod';
import { KINDS, OFFICIAL } from './providers.mjs';

globalThis.AI_SDK_LOG_WARNINGS = false;
const env = process.env;
const setups = {
  anthropic: [OFFICIAL.anthropic, env.ANTHROPIC_API_KEY, env.EVIDRY_ANTHROPIC_MODEL || 'claude-haiku-5-5'],
  openai: [OFFICIAL.openai, env.OPENAI_API_KEY, env.EVIDRY_OPENAI_MODEL],
  google: [OFFICIAL.google, env.GEMINI_API_KEY, env.EVIDRY_GOOGLE_MODEL],
  compatible: [env.EVIDRY_COMPATIBLE_URL, env.EVIDRY_COMPATIBLE_KEY || 'none', env.EVIDRY_COMPATIBLE_MODEL],
};
const schema = z.object({ colours: z.array(z.string()) });

async function attempt(kind, [url, key, model], extra) {
  try {
    const result = await generateText({
      model: KINDS[kind](url, key, model),
      prompt: 'Name two colours.',
      maxOutputTokens: 1000,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(60_000),
      ...extra,
    });
    return {
      ok: true,
      finishReason: result.finishReason,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      object: extra.output ? result.output : undefined,
    };
  } catch (error) {
    // Only the kind of error and its status: provider messages can echo part of a key.
    return { ok: false, error: error.constructor.name, status: error.statusCode, finishReason: error.finishReason };
  }
}

const report = {};
for (const [kind, setup] of Object.entries(setups)) {
  if (!setup.every(Boolean)) {
    report[kind] = 'skipped: not set up';
    continue;
  }
  const [url, , model] = setup;
  report[kind] = {
    model,
    text: await attempt(kind, setup, {}),
    structured: await attempt(kind, setup, { output: Output.object({ schema }) }),
    truncated: await attempt(kind, setup, { prompt: 'Count from 1 to 500.', maxOutputTokens: 20 }),
    'wrong model': await attempt(kind, [url, setup[1], 'no-such-model'], {}),
    'wrong key': kind === 'compatible' && !env.EVIDRY_COMPATIBLE_KEY
      ? 'skipped: server has no key'
      : await attempt(kind, [url, 'wrong-key', model], {}),
  };
}

console.log(JSON.stringify(report, null, 2));
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(new URL('./results/live.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
