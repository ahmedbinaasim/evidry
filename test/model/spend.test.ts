import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PRICES, PRICES_CHECKED, priceFor, pricesAreOld } from '../../src/model/prices.js';
import { Budget, estimateTokens, money } from '../../src/model/spend.js';
import { ModelConfigError, SpendLimitError } from '../../src/model/types.js';

describe('prices', () => {
  it('ships a table whose every entry is a plausible price', () => {
    expect(Object.keys(PRICES).length).toBeGreaterThan(10);
    for (const [model, { input, output }] of Object.entries(PRICES)) {
      expect(input, model).toBeGreaterThan(0);
      expect(output, model).toBeGreaterThanOrEqual(input);
      expect(output, model).toBeLessThan(500);
    }
    expect(Date.parse(PRICES_CHECKED)).not.toBeNaN();
  });

  it('prefers the user’s price, then the table, and knows nothing else', () => {
    expect(priceFor('claude-haiku-5-5')).toEqual({ input: 0.5, output: 2.5 });
    expect(priceFor('claude-haiku-5-5', { 'claude-haiku-5-5': { input_usd_per_million: 1, output_usd_per_million: 2 } })).toEqual({ input: 1, output: 2 });
    expect(priceFor('my-local-model')).toBeUndefined();
    expect(priceFor('constructor')).toBeUndefined();
    expect(priceFor('my-local-model', { 'my-local-model': { input_usd_per_million: 0, output_usd_per_million: 0 } })).toEqual({ input: 0, output: 0 });
  });

  it('says when the table is old', () => {
    expect(pricesAreOld(new Date('2027-01-01'))).toBe(false);
    expect(pricesAreOld(new Date('2028-01-01'))).toBe(true);
  });
});

describe('estimating tokens', () => {
  it('counts three bytes to a token, rounding up', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a'.repeat(300))).toBe(100);
    expect(estimateTokens('a'.repeat(301))).toBe(101);
  });

  it('does not undercount text in other scripts', () => {
    expect(estimateTokens('日本語'.repeat(10))).toBeGreaterThanOrEqual(30);
  });
});

const call = (prompt = 'x'.repeat(3000), maxOutputTokens = 1000) => ({ system: 's', prompt, maxOutputTokens });

describe('the spending limit', () => {
  const budget = (extra = {}) => new Budget({ limitUsd: 0.01, ...extra });

  it('estimates a call before it is made, counting everything it may write', () => {
    const estimate = budget().estimate('claude-haiku-5-5', call());
    expect(estimate.inputTokens).toBe(64 + 1001);
    expect(estimate.outputTokens).toBe(1000);
    expect(estimate.costUsd).toBeCloseTo((1065 * 0.5 + 1000 * 2.5) / 1_000_000, 10);
  });

  it('counts the schema the model is asked to follow', () => {
    const plain = budget().estimate('claude-haiku-5-5', call());
    const shaped = budget().estimate('claude-haiku-5-5', { ...call(), schema: z.object({ rules: z.array(z.object({ id: z.string(), text: z.string() })) }) });
    expect(shaped.inputTokens).toBeGreaterThan(plain.inputTokens + 20);
  });

  it('lets a call through that fits and refuses one that does not, saying why', () => {
    const b = budget();
    const small = b.estimate('claude-haiku-5-5', call('x', 100));
    expect(() => b.assertFits('claude-haiku-5-5', small)).not.toThrow();
    const big = b.estimate('claude-haiku-5-5', call('x'.repeat(30_000), 8000));
    expect(() => b.assertFits('claude-haiku-5-5', big)).toThrow(SpendLimitError);
    expect(() => b.assertFits('claude-haiku-5-5', big)).toThrow(/limit/);
  });

  it('counts what a call used, and refuses a call that no longer fits', () => {
    const b = budget();
    const estimate = b.estimate('claude-haiku-5-5', call('x', 100));
    const dollars = b.record('claude-haiku-5-5', estimate, { inputTokens: 2000, outputTokens: 4000 });
    expect(dollars).toBeCloseTo((2000 * 0.5 + 4000 * 2.5) / 1_000_000, 10);
    expect(b.spentUsd).toBeCloseTo(dollars, 12);
    expect(() => b.assertFits('claude-haiku-5-5', b.estimate('claude-haiku-5-5', call('x', 3000)))).toThrow(SpendLimitError);
  });

  it('charges a call whose use was not reported at its estimate, and says so', () => {
    const b = budget();
    const estimate = b.estimate('claude-haiku-5-5', call());
    b.record('claude-haiku-5-5', estimate, {});
    b.record('claude-haiku-5-5', estimate, { inputTokens: 10 });
    expect(b.spentUsd).toBeCloseTo(estimate.costUsd! + (10 * 0.5 + 1000 * 2.5) / 1_000_000, 10);
    expect(b.summary()).toMatch(/2 call\(s\) reported no use/);
  });

  describe('for a model with no known price', () => {
    it('refuses to guess, and says how to give one', () => {
      expect(() => budget().estimate('my-local-model', call())).toThrow(ModelConfigError);
      expect(() => budget().estimate('my-local-model', call())).toThrow(/prices.*token_limit/);
    });

    it('keeps a limit on tokens instead', () => {
      const b = budget({ tokenLimit: 3000 });
      const estimate = b.estimate('my-local-model', call('x', 100));
      expect(estimate.costUsd).toBeUndefined();
      b.assertFits('my-local-model', estimate);
      b.record('my-local-model', estimate, { inputTokens: 2000, outputTokens: 500 });
      expect(b.spentUsd).toBe(0);
      expect(() => b.assertFits('my-local-model', b.estimate('my-local-model', call('x', 1000)))).toThrow(/token limit/);
    });

    it('uses a price the user gave', () => {
      const prices = { 'my-local-model': { input_usd_per_million: 0, output_usd_per_million: 0 } };
      const b = budget({ prices });
      expect(b.estimate('my-local-model', call()).costUsd).toBe(0);
    });
  });

  it('keeps a token limit alongside a price', () => {
    const b = new Budget({ limitUsd: 100, tokenLimit: 1000 });
    expect(() => b.assertFits('claude-haiku-5-5', b.estimate('claude-haiku-5-5', call()))).toThrow(/token limit/);
  });
});

describe('writing money', () => {
  it.each([
    [2, '2.00'],
    [0.5, '0.50'],
    [0.0123, '0.01'],
    [0.00042, '0.00042'],
    [0, '0.0'],
  ])('writes %s as $%s', (dollars, text) => {
    expect(money(dollars)).toBe(text);
  });
});
