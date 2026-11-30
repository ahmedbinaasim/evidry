// T05 throwaway: how each of the four provider kinds is set up. baseURL is always explicit.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

export const OFFICIAL = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
};

export const KINDS = {
  anthropic: (baseURL, apiKey, model) => createAnthropic({ baseURL, apiKey })(model),
  openai: (baseURL, apiKey, model) => createOpenAI({ baseURL, apiKey })(model),
  google: (baseURL, apiKey, model) => createGoogleGenerativeAI({ baseURL, apiKey })(model),
  compatible: (baseURL, apiKey, model, options = { supportsStructuredOutputs: true }) =>
    createOpenAICompatible({ name: 'compatible', baseURL, apiKey, ...options })(model),
};
