// Proves what shop-ts.yaml claims. Copied into a copy of the project to run; never part of it.
import { expect, it } from 'vitest';
import { subtotal } from '../src/cart';
import { shipping, total } from '../src/checkout';

const line = (price: number, quantity = 1) => [{ price, quantity }];

it('subtotal', () => {
  expect(subtotal([...line(250, 2), ...line(100, 3)])).toBe(800);
});

it('quantity', () => {
  for (const quantity of [0, -1, 1.5]) expect(() => subtotal(line(100, quantity))).toThrow();
});

it('discount-floor', () => {
  expect(total(line(1000), 200) - shipping(line(1000))).toBeGreaterThanOrEqual(0);
});

it('free-shipping', () => {
  // 6000 less 50 percent is 3000, under the 5000 needed.
  expect(total(line(6000), 50)).toBe(3500);
});

it('empty-cart', () => {
  expect(total([])).toBe(0);
});
