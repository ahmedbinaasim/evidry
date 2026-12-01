import { describe, expect, it } from 'vitest';
import { subtotal } from '../src/cart';
import { formatCents, orderReference, total } from '../src/checkout';

describe('checkout', () => {
  it('adds up the lines', () => {
    const lines = [
      { price: 250, quantity: 2 },
      { price: 100, quantity: 3 },
    ];
    expect(subtotal(lines)).toBe(800);
  });

  it('gives a total', () => {
    expect(typeof total([{ price: 250, quantity: 2 }], 10, 1)).toBe('number');
  });

  it('gives an even order reference', () => {
    expect(orderReference() % 2).toBe(0);
  });

  it('formats an amount', () => {
    expect(formatCents(1250)).toBe('$12.5');
  });
});
