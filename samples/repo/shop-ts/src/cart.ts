export interface Line {
  price: number;
  quantity: number;
}

export function subtotal(lines: Line[]): number {
  let sum = 0;
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new RangeError(`invalid quantity: ${line.quantity}`);
    }
    sum += line.price * line.quantity;
  }
  return sum;
}

export function discounted(amount: number, percent: number): number {
  return amount - Math.round((amount * percent) / 100);
}
