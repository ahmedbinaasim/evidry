// The booking sample as the Jest plugin's fixture, shared by the local and container checks.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { Fixture } from '../checks.js';

const samples = fileURLToPath(new URL('../../../samples/', import.meta.url));
const expected = parse(readFileSync(join(samples, 'expected', 'booking-js.yaml'), 'utf8')) as {
  existing_tests: Record<string, { result: 'pass' | 'fail' | 'flaky' }>;
};

const head = "const { price } = require('../src/booking');\nconst room = { name: 'Blue', capacity: 2, rate: 10000 };\n";

export const fixture: Fixture = {
  // Set to check the plugin against a copy of the sample with another Jest installed.
  repository: resolve(process.env.EVIDRY_JEST_SAMPLE || join(samples, 'repo', 'booking-js')),
  project: { path: '.', language: 'javascript', test_runner: 'jest' },
  existingTests: Object.fromEntries(
    Object.entries(expected.existing_tests).map(([name, { result }]) => [name, result]),
  ),
  existingTestFile: 'test/booking.test.js',
  sourceFile: 'src/booking.js',
  functions: [
    { name: 'checkGuests', startLine: 3, endLine: 7 },
    { name: 'nights', startLine: 9, endLine: 13 },
    { name: 'price', startLine: 15, endLine: 19 },
    { name: 'label', startLine: 40, endLine: 42 },
  ],
  target: 'price',
  context: ['src/dates.js', 'test/booking.test.js'],
  names: { holds: 'holds', broken: 'broken', neverStarts: 'never starts', hangs: 'hangs' },
  tests: {
    assertion: "it('holds', () => expect(1).toBe(1));\nit('broken', () => expect(1).toBe(2));\n",
    syntaxError: "it(\n",
    setupError: `describe('s', () => {
  beforeEach(() => {
    throw new Error('no setup');
  });
  it('never starts', () => {});
});
`,
    loop: "it('loops', () => {\n  for (;;);\n});\n",
    hang: "it('hangs', () => new Promise(() => {}), 300);\n",
    strong: `${head}it('charges for each night', () => expect(price(room, '2027-03-01', '2027-03-04')).toBe(30000));\n`,
    weak: `${head}it('gives something', () => expect(price(room, '2027-03-01', '2027-03-04')).toBeDefined());\n`,
  },
  edit: { find: 'room.rate * count', replace: 'room.rate + count' },
};
