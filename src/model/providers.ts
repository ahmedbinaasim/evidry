// The four kinds of provider, through the Vercel AI SDK (checked in T05), behind Transport.
//
// What T05 found, and this follows:
//  - a model is always an object, never a name, which the SDK would send to Vercel's gateway;
//  - the address is always given, so an environment variable such as ANTHROPIC_BASE_URL cannot
//    redirect a request to somewhere the user did not name;
//  - the SDK is told not to retry, because Evidry counts and limits each request itself;
//  - OpenAI-compatible servers are told they accept schemas, or the schema is silently left out;
//  - errors are rewritten, as the SDK's own carry the request, which holds the user's code.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, generateText, NoObjectGeneratedError, Output, type LanguageModel } from 'ai';
import type { Settings } from '../settings.js';
import { safeText } from './redact.js';
import { ModelConfigError, ModelError, type Transport } from './types.js';

type ModelSetting = NonNullable<Settings['model']>;

const DEFAULTS = {
  anthropic: { url: 'https://api.anthropic.com/v1', key: 'ANTHROPIC_API_KEY' },
  openai: { url: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  google: { url: 'https://generativelanguage.googleapis.com/v1beta', key: 'GEMINI_API_KEY' },
  'openai-compatible': { url: undefined, key: undefined },
} as const;

export interface Endpoint {
  provider: ModelSetting['provider'];
  /** The address requests go to. */
  url: string;
  /** Where the key comes from, if a key is used. */
  keyVariable?: string;
}

/** Where a model's requests go and which variable holds its key. */
export function endpointOf(model: ModelSetting): Endpoint {
  const defaults = DEFAULTS[model.provider];
  const url = model.base_url ?? defaults.url;
  if (!url) throw new ModelConfigError('An openai-compatible model needs a base_url.');
  return { provider: model.provider, url, keyVariable: model.api_key_env ?? defaults.key };
}

function languageModel(setting: ModelSetting, apiKey: string | undefined): LanguageModel {
  const { url } = endpointOf(setting);
  switch (setting.provider) {
    case 'anthropic':
      return createAnthropic({ baseURL: url, apiKey })(setting.name);
    case 'openai':
      return createOpenAI({ baseURL: url, apiKey })(setting.name);
    case 'google':
      return createGoogleGenerativeAI({ baseURL: url, apiKey })(setting.name);
    case 'openai-compatible':
      return createOpenAICompatible({ name: 'compatible', baseURL: url, apiKey, supportsStructuredOutputs: true })(
        setting.name,
      );
  }
}

/** How long to wait before another try, if the provider said. */
function retryAfter(headers: Record<string, string> | undefined): number | undefined {
  const milliseconds = Number(headers?.['retry-after-ms']);
  if (Number.isFinite(milliseconds) && milliseconds >= 0) return milliseconds;
  const seconds = Number(headers?.['retry-after']);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/** Turns what the SDK threw into a ModelError that holds no request. */
export function toModelError(error: unknown, secrets: readonly string[] = []): ModelError {
  if (error instanceof ModelError) return error;
  if (NoObjectGeneratedError.isInstance(error)) {
    return new ModelError(
      `The model's reply did not have the expected shape (it stopped because: ${error.finishReason ?? 'unknown'}).`,
      'bad-reply',
      { usage: { inputTokens: error.usage?.inputTokens, outputTokens: error.usage?.outputTokens } },
    );
  }
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    const said = safeText(error.message, 300, secrets);
    const details = { status, retryAfterMs: retryAfter(error.responseHeaders) };
    if (status === 401 || status === 403) return new ModelError(`The provider refused the key (${status}). ${said}`, 'auth', details);
    if (status === 429) return new ModelError(`The provider is limiting requests (429). ${said}`, 'rate-limit', details);
    if (status !== undefined && status >= 500) return new ModelError(`The provider had an error (${status}). ${said}`, 'server', details);
    if ((status === 400 || status === 413) && /too long|too large|context|maximum|exceed|limit/i.test(error.message)) {
      return new ModelError(`The request was too long for the model (${status}). ${said}`, 'too-long', details);
    }
    if (status === undefined) return new ModelError(`Could not reach the provider. ${said}`, 'network', details);
    // An answer that came but cannot be read, such as a web page from a proxy.
    if (status >= 200 && status < 300) return new ModelError(`The provider's reply could not be read. ${said}`, 'bad-reply', details);
    return new ModelError(`The provider rejected the request (${status}). ${said}`, 'other', details);
  }
  const name = (error as { name?: string })?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new ModelError('The model did not answer in time.', 'timeout');
  }
  return new ModelError(`The model call failed: ${safeText(String((error as Error)?.message ?? error), 300, secrets)}`, 'other');
}

/**
 * A transport to one model. `env` holds the key, and is read only here; the key goes to the
 * provider's own library and nowhere else.
 */
export function sdkTransport(
  setting: ModelSetting,
  env: Record<string, string | undefined> = process.env,
): Transport {
  const { keyVariable } = endpointOf(setting);
  const apiKey = keyVariable ? env[keyVariable] : undefined;
  if (keyVariable && !apiKey && setting.provider !== 'openai-compatible') {
    throw new ModelConfigError(`${keyVariable} is not set. Evidry reads the ${setting.provider} key from there.`);
  }
  if (keyVariable && !apiKey && setting.api_key_env) {
    throw new ModelConfigError(`${keyVariable} is not set, but api_key_env names it.`);
  }
  const model = languageModel(setting, apiKey ?? (setting.provider === 'openai-compatible' ? 'none' : undefined));
  const secrets = apiKey ? [apiKey] : [];

  return {
    async send({ system, prompt, schema, maxOutputTokens, signal }) {
      try {
        const result = await generateText({
          model,
          instructions: system,
          prompt,
          maxOutputTokens,
          maxRetries: 0,
          abortSignal: signal,
          ...(schema ? { output: Output.object({ schema }) } : {}),
        });
        return {
          text: result.text,
          ...(schema ? { object: result.output } : {}),
          usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
          finishReason: result.finishReason,
        };
      } catch (error) {
        throw toModelError(error, secrets);
      }
    },
  };
}
