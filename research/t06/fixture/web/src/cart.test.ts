import { transform } from 'esbuild';
import { expect, it } from 'vitest';
import { total } from './cart.js';

it('never goes below zero', () => {
  expect(total([100, 250], 999)).toBe('$0.00');
});

it('subtracts the discount', () => {
  expect(total([100, 250], 50)).toBe('$3.00');
});

it('can run a platform binary', async () => {
  const out = await transform('const a: number = 1', { loader: 'ts' });
  expect(out.code).toContain('const a = 1');
});
