import { discounted, type Line, subtotal } from './cart';

const SHIPPING = 500;
const FREE_FROM = 5000;
const WRAPPING = 200;

export function shipping(lines: Line[]): number {
  if (lines.length === 0) return 0;
  return subtotal(lines) >= FREE_FROM ? 0 : SHIPPING;
}

export function total(lines: Line[], discountPercent = 0, wrappedItems = 0): number {
  return discounted(subtotal(lines), discountPercent) + shipping(lines) + wrappedItems * WRAPPING;
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function orderReference(): number {
  return Math.floor(Math.random() * 1_000_000);
}
