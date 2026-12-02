// The shop sample as the Vitest plugin's fixture, shared by the local and container checks.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { Fixture } from '../checks.js';

const samples = fileURLToPath(new URL('../../../samples/', import.meta.url));
const expected = parse(readFileSync(join(samples, 'expected', 'shop-ts.yaml'), 'utf8')) as {
  existing_tests: Record<string, { result: 'pass' | 'fail' | 'flaky' }>;
};

const head = "import { expect, it } from 'vitest';\n";
const total = `${head}import { total } from '../src/checkout';\n`;

export const fixture: Fixture = {
  // Set to check the plugin against a copy of the sample with another Vitest installed.
  repository: resolve(process.env.EVIDRY_VITEST_SAMPLE || join(samples, 'repo', 'shop-ts')),
  project: { path: '.', language: 'typescript', test_runner: 'vitest' },
  existingTests: Object.fromEntries(
    Object.entries(expected.existing_tests).map(([name, { result }]) => [name, result]),
  ),
  existingTestFile: 'test/checkout.test.ts',
  sourceFile: 'src/checkout.ts',
  functions: [
    { name: 'shipping', startLine: 7, endLine: 10 },
    { name: 'total', startLine: 12, endLine: 14 },
    { name: 'formatCents', startLine: 16, endLine: 18 },
  ],
  target: 'total',
  context: ['src/cart.ts', 'test/checkout.test.ts'],
  names: { holds: 'holds', broken: 'broken', neverStarts: 'never starts', hangs: 'hangs' },
  tests: {
    assertion: `${head}it('holds', () => expect(1).toBe(1));\nit('broken', () => expect(1).toBe(2));\n`,
    syntaxError: `${head}it(\n`,
    setupError: `import { beforeEach, describe, it } from 'vitest';
describe('s', () => {
  beforeEach(() => {
    throw new Error('no setup');
  });
  it('never starts', () => {});
});
`,
    loop: `${head}it('loops', () => {\n  for (;;);\n});\n`,
    hang: `${head}it('hangs', () => new Promise(() => {}), 300);\n`,
    strong: `${total}it('charges for wrapping', () => expect(total([{ price: 250, quantity: 2 }], 0, 1)).toBe(1200));\n`,
    weak: `${total}it('gives something', () => expect(total([{ price: 250, quantity: 2 }])).toBeDefined());\n`,
  },
  edit: { find: 'wrappedItems * WRAPPING', replace: 'wrappedItems + WRAPPING' },
};
