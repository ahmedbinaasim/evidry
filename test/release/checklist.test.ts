// The repeatable checks of spec section 15.2, by name: each says which tests stand for it, and this
// fails if one of them is renamed away or deleted, so that the list cannot quietly shrink.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

const CHECKS: Record<string, [file: string, title: string][]> = {
  'keep-or-drop': [
    ['unit/unit.test.ts', 'keeps tests that catch bugs or confirm a rule, drops the others with reasons, and writes only what is kept'],
    ['unit/samples.ts', '%s: keeps tests, confirms the rule the code obeys and holds the one it breaks'],
  ],
  'suspected bugs': [
    ['unit/unit.test.ts', 'does not write a held scenario again, and judges a kept test that fails later by the same conditions'],
    ['report/model.test.ts', 'never calls a rule in conflict contradicted, and a confirmation needs its test to pass now'],
  ],
  'QA filtering': [
    ['qa/cases.test.ts', 'proposes cases for the rules, and drops what fails the checks, with the reason'],
    ['qa/rules.test.ts', 'drops a rule or question whose quote is not in the document, and says why'],
  ],
  'changed rules': [
    ['qa/rules.test.ts', 'keeps an approved rule as it is and adds a proposed change when the document says something else'],
    ['state/state.test.ts', 'is stale, and no longer confirmed, when the wording changes'],
  ],
  'changed code': [
    ['unit/diff.test.ts', 'works on the changed function alone, and confirms again a rule whose code changed'],
    ['state/state.test.ts', 'stays confirmed but is flagged when the code behind it changes'],
  ],
  'team merges': [
    ['state/state.test.ts', 'merges cleanly when each side remembered something different'],
    ['state/state.test.ts', 'stops, and changes nothing, when both sides changed the same entry'],
  ],
  'spending limits': [
    ['model/spend.test.ts', 'lets a call through that fits and refuses one that does not, saying why'],
    ['unit/unit.test.ts', 'stops at the spending limit and says what it did not reach'],
  ],
  'secret redaction': [
    ['model/redact.test.ts', 'finds the exact values of this machine’s own secret variables, wherever they appear'],
    ['model/redact.test.ts', 'finds nothing in the sample projects’ own code'],
  ],
};

describe('the repeatable release checks', () => {
  it('are all there, eight of them, each with tests that exist', () => {
    expect(Object.keys(CHECKS)).toHaveLength(8);
    for (const [name, tests] of Object.entries(CHECKS)) {
      for (const [file, title] of tests) {
        const text = readFileSync(join(root, file), 'utf8');
        expect(text.includes(`'${title}'`), `${name}: "${title}" in test/${file}`).toBe(true);
      }
    }
  });

  it('replay recorded model replies for the flows that call a model', () => {
    for (const file of ['qa/recordings/shop-ts.json', 'qa/recordings/booking-js.json', 'qa/recordings/library-py.json', 'unit/recordings/samples.json']) {
      expect(JSON.parse(readFileSync(join(root, file), 'utf8')).recordings.length, file).toBeGreaterThan(0);
    }
  });
});
