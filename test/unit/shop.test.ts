// `unit` on the TypeScript sample with real Vitest: obeyed rules are confirmed by a change that
// makes their test fail, and a rule the code breaks is never confirmed. Needs the sample's
// dependencies: `npm run check:samples`. Bugs are not planted here (that is StrykerJS's job and is
// checked on its own), so tests are kept for the rules they prove.
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ModelService, type Transport } from '../../src/model/index.js';
import { javascriptLanguage } from '../../src/plugins/javascript/index.js';
import { vitestRunner } from '../../src/plugins/vitest/index.js';
import { createRunner } from '../../src/runner/index.js';
import { parseSettings } from '../../src/settings.js';
import { loadAllState } from '../../src/state/index.js';
import { proposeTests } from '../../src/unit/index.js';
import { BREAK_SYSTEM, FAILURE_SYSTEM, MATCH_SYSTEM, TESTS_SYSTEM } from '../../src/unit/prompts.js';
import { folder } from '../runner/helpers.js';

const sample = join(fileURLToPath(new URL('../../samples/', import.meta.url)), 'repo', 'shop-ts');

const RULES = `# checkout rules

## CHK-1: Subtotal
Status: approved

The subtotal is the sum of price times quantity over every line in the cart.

## CHK-2: Quantity
Status: approved

A quantity that is not a whole number of at least 1 is rejected.

## CHK-3: Discount floor
Status: approved

A discount never reduces the amount below zero.

## CHK-4: Free shipping
Status: approved

Shipping is free when the amount left after the discount is 5000 cents or more.

## CHK-5: Empty cart
Status: approved

An empty cart costs nothing.
`;

const CART = "import { expect, it } from 'vitest';\nimport { subtotal } from '../src/cart';";
const CHECKOUT = "import { expect, it } from 'vitest';\nimport { shipping, total } from '../src/checkout';\nconst line = (price: number, quantity = 1) => [{ price, quantity }];";

const tests: Record<string, { header: string; tests: { name: string; rules: string[]; code: string }[] }> = {
  'src/cart.ts::subtotal': {
    header: CART,
    tests: [
      { name: 'adds up the lines', rules: ['CHK-1'], code: "it('adds up the lines', () => {\n  expect(subtotal([{ price: 250, quantity: 2 }, { price: 100, quantity: 3 }])).toBe(800);\n});" },
      { name: 'rejects a quantity that is not whole or is below one', rules: ['CHK-2'], code: "it('rejects a quantity that is not whole or is below one', () => {\n  for (const quantity of [0, -1, 1.5]) expect(() => subtotal([{ price: 100, quantity }])).toThrow();\n});" },
      { name: 'adds up the lines to one more than they come to', rules: ['CHK-1'], code: "it('adds up the lines to one more than they come to', () => {\n  expect(subtotal([{ price: 250, quantity: 2 }, { price: 100, quantity: 3 }])).toBe(801);\n});" },
    ],
  },
  'src/checkout.ts::shipping': {
    header: CHECKOUT,
    tests: [
      { name: 'charges shipping when the discounted amount is under 5000', rules: ['CHK-4'], code: "it('charges shipping when the discounted amount is under 5000', () => {\n  expect(total(line(6000), 50)).toBe(3500);\n});" },
    ],
  },
  'src/checkout.ts::total': {
    header: CHECKOUT,
    tests: [
      { name: 'an empty cart costs nothing', rules: ['CHK-5'], code: "it('an empty cart costs nothing', () => {\n  expect(total([])).toBe(0);\n});" },
      { name: 'a large discount leaves nothing to pay for the goods', rules: ['CHK-3'], code: "it('a large discount leaves nothing to pay for the goods', () => {\n  expect(total(line(1000), 200) - shipping(line(1000))).toBeGreaterThanOrEqual(0);\n});" },
    ],
  },
};

const BREAKS: Record<string, [string, string, string]> = {
  'CHK-1': ['src/cart.ts', 'sum += line.price * line.quantity;', 'sum += line.price + line.quantity;'],
  'CHK-2': ['src/cart.ts', 'line.quantity < 1', 'line.quantity < 0'],
  'CHK-5': ['src/checkout.ts', 'if (lines.length === 0) return 0;', 'if (lines.length === 0) return 500;'],
};

function model(): Transport {
  const reply = (object: unknown) => ({ text: JSON.stringify(object), object, usage: { inputTokens: 500, outputTokens: 200 }, finishReason: 'stop' as const });
  return {
    async send(request) {
      if (request.system === MATCH_SYSTEM) {
        return reply({
          functions: [
            { name: 'src/cart.ts::subtotal', rules: ['CHK-1', 'CHK-2'] },
            { name: 'src/checkout.ts::shipping', rules: ['CHK-4', 'CHK-5'] },
            { name: 'src/checkout.ts::total', rules: ['CHK-3', 'CHK-5'] },
          ],
        });
      }
      if (request.system === TESTS_SYSTEM) {
        return reply(tests[/Function (\S+):/.exec(request.prompt)![1]!] ?? { header: '', tests: [] });
      }
      if (request.system === FAILURE_SYSTEM) {
        // A test that expects what the rule says is right; one that expects 801 is not.
        const agrees = !request.prompt.includes('801');
        return reply({ agrees, reason: agrees ? 'The test expects what the rule says.' : 'The rule says 800, not 801.' });
      }
      if (request.system === BREAK_SYSTEM) {
        const [file, find, replace] = BREAKS[/Rule (CHK-\d+):/.exec(request.prompt)![1]!]!;
        return reply({ possible: true, reason: '', file, find, replace, description: 'Changed the code the rule is about.' });
      }
      throw new Error('unexpected request');
    },
  };
}

describe.runIf(process.env.EVIDRY_SAMPLE_TESTS)('unit on the TypeScript sample', () => {
  it('confirms the rules the code obeys, and not the ones it breaks', async () => {
    const repository = folder({ 'evidry/rules/checkout.md': RULES });
    if (!existsSync(join(sample, 'node_modules'))) throw new Error(`Run "npm ci" in ${sample} first.`);
    cpSync(sample, repository, { recursive: true });
    const settings = parseSettings(
      'projects:\n  - { path: ., language: typescript, test_runner: vitest }\nmodel: { provider: anthropic, name: claude-haiku-5-5 }\nisolation: none\nrepeat_runs: 2\n',
    );
    const runner = await createRunner(repository, settings);
    const transport = model();
    const service = new ModelService({ repository, settings, env: {}, transport: () => transport, yesSend: true });
    const result = await proposeTests({
      repository, settings, service, runner, paths: ['src'], env: {},
      plugins: () => ({
        language: { ...javascriptLanguage, plantBugs: async () => ({ files: {} }) },
        runner: vitestRunner,
      }),
      now: () => new Date('2026-12-06T10:00:00Z'),
    });
    const outcome = result.projects[0]!;

    expect(outcome.kept.map((t) => t.rules[0]).sort()).toEqual(['CHK-1', 'CHK-2', 'CHK-5']);
    expect(outcome.confirmed.map((c) => c.rule).sort()).toEqual(['CHK-1', 'CHK-2', 'CHK-5']);
    expect(outcome.unconfirmed).toEqual([]);
    // The two rules the code breaks are reported as suspected bugs and held, never called confirmed. A
    // wrong test of a rule the code obeys is held as unexplained: obeyed rules are never accused.
    const byRule = Object.fromEntries(outcome.held.map((h) => [h.rules[0], h.kind]));
    expect(byRule).toEqual({ 'CHK-3': 'suspected bug', 'CHK-4': 'suspected bug', 'CHK-1': 'unexplained failure' });
    expect(outcome.held.find((h) => h.rules[0] === 'CHK-1')!.reason).toContain('The rule says 800, not 801.');
    const held = outcome.held.find((h) => h.rules[0] === 'CHK-4')!;
    const text = readFileSync(join(repository, held.file), 'utf8');
    expect(text.split('\n')[0]).toBe('// Held by Evidry: suspected bug.');
    expect(text).toContain("it('charges shipping when the discounted amount is under 5000'");
    expect(held.file).toMatch(/^evidry[\\/]held[\\/]HELD-\d+[\\/]checkout\.evidry\.test\.ts\.held$/);
    expect(Object.keys(loadAllState(repository).byFeature.checkout!.held)).toHaveLength(3);
    expect(outcome.confirmed.map((c) => c.rule)).not.toContain('CHK-3');

    const state = loadAllState(repository).byFeature.checkout!;
    expect(Object.keys(state.rules).sort()).toEqual(['CHK-1', 'CHK-2', 'CHK-5']);
    expect(state.rules['CHK-2']!.confirmations[0]).toMatchObject({ date: '2026-12-06', change: expect.stringContaining('line.quantity < 0') });

    // The code in the repository was never changed, and the kept tests are in new files.
    expect(readFileSync(join(repository, 'src', 'cart.ts'), 'utf8')).toBe(readFileSync(join(sample, 'src', 'cart.ts'), 'utf8'));
    expect(outcome.files.sort()).toEqual(['test/cart.evidry.test.ts', 'test/checkout.evidry.test.ts']);
  }, 600_000);
});
