// The spending limit (spec section 12). Every call is estimated before it is made and is not made
// if it could take the run over the limit. What a call really used then replaces the estimate.
// All of this is an estimate: it is not what the provider will bill.
import { z } from 'zod';
import type { Settings } from '../settings.js';
import { priceFor, type Price } from './prices.js';
import { ModelConfigError, SpendLimitError, type ModelCall, type Usage } from './types.js';

/**
 * Tokens in some text, on the high side: three bytes to a token. Code and English come to about
 * four characters a token, and other scripts to about one character in three bytes, so this is
 * never much too low.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

/** What a request costs the model for its framing: roles, separators and the like. */
const OVERHEAD_TOKENS = 64;

export interface Estimate {
  inputTokens: number;
  /** Counted as all that the call may write, because that is the most it can cost. */
  outputTokens: number;
  /** Absent when the model has no known price. */
  costUsd?: number;
}

export interface BudgetOptions {
  limitUsd: number;
  tokenLimit?: number;
  prices?: Settings['prices'];
}

export class Budget {
  spentUsd = 0;
  spentTokens = 0;
  /** Calls whose real use was not reported and were charged at their estimate. */
  unreported = 0;

  constructor(private readonly options: BudgetOptions) {}

  static from(settings: Settings): Budget {
    return new Budget({ limitUsd: settings.spend_limit_usd, tokenLimit: settings.token_limit, prices: settings.prices });
  }

  /** The price of a model, or an error that says how to give one: a limit must not be guessed. */
  price(model: string): Price | undefined {
    const price = priceFor(model, this.options.prices);
    if (!price && this.options.tokenLimit === undefined) {
      throw new ModelConfigError(
        `No price is known for ${model}, so the spending limit cannot be kept. ` +
          `Give its price under "prices" in evidry.yaml, or set "token_limit".`,
      );
    }
    return price;
  }

  estimate(model: string, call: Pick<ModelCall, 'system' | 'prompt' | 'schema' | 'maxOutputTokens'>): Estimate {
    const schema = call.schema ? JSON.stringify(z.toJSONSchema(call.schema)) : '';
    const inputTokens = OVERHEAD_TOKENS + estimateTokens(call.system + call.prompt + schema);
    const price = this.price(model);
    return {
      inputTokens,
      outputTokens: call.maxOutputTokens,
      costUsd: price && cost(price, inputTokens, call.maxOutputTokens),
    };
  }

  /** Throws unless the call, as estimated, fits in what is left. */
  assertFits(model: string, estimate: Estimate): void {
    const { limitUsd, tokenLimit } = this.options;
    if (estimate.costUsd !== undefined && this.spentUsd + estimate.costUsd > limitUsd) {
      throw new SpendLimitError(
        `The next call to ${model} could cost up to $${money(estimate.costUsd)}, and $${money(this.spentUsd)} ` +
          `of the $${money(limitUsd)} limit is already used. It was not made.`,
      );
    }
    const tokens = estimate.inputTokens + estimate.outputTokens;
    if (tokenLimit !== undefined && this.spentTokens + tokens > tokenLimit) {
      throw new SpendLimitError(
        `The next call to ${model} could use ${tokens} tokens, and ${this.spentTokens} of the ` +
          `${tokenLimit} token limit are already used. It was not made.`,
      );
    }
  }

  /** Counts what a call used. Use that the provider did not report is charged at the estimate. */
  record(model: string, estimate: Estimate, usage: Usage): number {
    const known = usage.inputTokens !== undefined && usage.outputTokens !== undefined;
    if (!known) this.unreported++;
    const inputTokens = usage.inputTokens ?? estimate.inputTokens;
    const outputTokens = usage.outputTokens ?? estimate.outputTokens;
    const price = priceFor(model, this.options.prices);
    const dollars = price ? cost(price, inputTokens, outputTokens) : 0;
    this.spentUsd += dollars;
    this.spentTokens += inputTokens + outputTokens;
    return dollars;
  }

  summary(): string {
    const { limitUsd, tokenLimit } = this.options;
    const parts = [`about $${money(this.spentUsd)} of $${money(limitUsd)} used`, `${this.spentTokens} tokens`];
    if (tokenLimit !== undefined) parts[1] += ` of ${tokenLimit}`;
    if (this.unreported > 0) parts.push(`${this.unreported} call(s) reported no use and were counted at their estimate`);
    return parts.join(', ');
  }
}

const cost = (price: Price, input: number, output: number) => (input * price.input + output * price.output) / 1_000_000;

/** Dollars with enough digits that a small amount does not look like nothing. */
export const money = (dollars: number) => (dollars >= 0.01 ? dollars.toFixed(2) : dollars.toPrecision(2));
