// What models cost, for the spending limit (spec section 12). Prices are never downloaded: this
// table ships with Evidry, a user's `prices` setting overrides it, and a model in neither has
// no known price, which the spending limit refuses to guess.
import type { Settings } from '../settings.js';

export interface Price {
  /** US dollars for a million tokens. */
  input: number;
  output: number;
}

/** When the table was last compared with the providers' own pricing pages. */
export const PRICES_CHECKED = '2026-12-02';

/**
 * Read from the providers' pricing pages on the date above:
 *   https://platform.claude.com/docs/en/about-claude/pricing
 *   https://developers.openai.com/api/docs/pricing
 *   https://aistudio.google.com/docs/pricing
 * Standard prices, with no discount for cached or batched input. Where a price depends on the
 * length of the prompt, this is the highest one, so that an estimate can only be too high.
 * Only models that are listed by their API names are here; anything else needs `prices`.
 */
export const PRICES: Readonly<Record<string, Price>> = {
  'claude-haiku-5-5': { input: 0.5, output: 2.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-fable-5-2': { input: 8, output: 40 },

  'gpt-6.2-astra': { input: 16, output: 60 },
  'gpt-6.2-sol': { input: 4, output: 15 },
  'gpt-6.1-terra': { input: 2, output: 7.5 },
  'gpt-6-luna': { input: 0.2, output: 0.75 },
  'gpt-5.5': { input: 10, output: 45 },
  'gpt-5.4': { input: 5, output: 22.5 },
  'gpt-5.4-mini': { input: 0.75, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, output: 1.25 },
  'gpt-5.2': { input: 1.75, output: 14 },
  'gpt-5.1': { input: 1.25, output: 10 },
  'gpt-5': { input: 1.25, output: 10 },
  'gpt-5-mini': { input: 0.25, output: 2 },
  'gpt-5-nano': { input: 0.05, output: 0.4 },
  'gpt-4.1': { input: 2, output: 8 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  o3: { input: 2, output: 8 },

  // Some Gemini Flash prices are halved until the end of 2026; these are the ones from 2027.
  'gemini-4-carbon': { input: 4, output: 20 },
  'gemini-4-argon': { input: 4, output: 20 },
  'gemini-4-neon': { input: 3, output: 15 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
  'gemini-3.8-flash': { input: 1.5, output: 7.5 },
  'gemini-3.6-flash': { input: 1.5, output: 7.5 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
};

/** The price of a model: the user's own, else the shipped table, else none. */
export function priceFor(model: string, own: Settings['prices'] = {}): Price | undefined {
  // Own entries only: a model called "constructor" must not find something inherited.
  const given = Object.hasOwn(own, model) ? own[model] : undefined;
  if (given) return { input: given.input_usd_per_million, output: given.output_usd_per_million };
  return Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
}

/** True when the shipped table is old enough that its prices may have changed. */
export function pricesAreOld(now = new Date(), days = 180): boolean {
  return now.getTime() - Date.parse(PRICES_CHECKED) > days * 24 * 60 * 60 * 1000;
}
