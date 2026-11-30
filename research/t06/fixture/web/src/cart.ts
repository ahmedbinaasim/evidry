import { formatCents } from '@fx/money';

export function total(prices: number[], discount: number): string {
  const sum = prices.reduce((a, b) => a + b, 0);
  return formatCents(sum - Math.min(discount, sum));
}
