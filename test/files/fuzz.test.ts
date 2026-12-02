// Random documents: whatever a person types, reading and printing is exact and a change never
// loses a line they wrote. A fixed seed makes a failure repeatable.
import { describe, expect, it } from 'vitest';
import { addCase, parseCases, printCases, setCaseStatus } from '../../src/files/cases.js';
import { parseDoc, printDoc } from '../../src/files/markdown.js';
import {
  addChecked, addOpenQuestion, addProposedChange, addRule, parseRules, printRules, setConflicts, setStatus,
} from '../../src/files/rules.js';

// EVIDRY_FUZZ_SEED tries other documents than the fixed ones.
const OFFSET = Number(process.env.EVIDRY_FUZZ_SEED ?? 0) * 100;

function random(seed: number) {
  seed += OFFSET;
  // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  '# Checkout rules', '## CHK-1: A discount is capped', '## CHK-2: Another rule', '## Open questions', '## Appendix',
  '## CASE-3: A case', 'Status: approved', 'Status: proposed', 'Status:   retired', 'Source: docs/a.md, "Discounts"',
  'Rules: CHK-1, CHK-2', 'Type: boundary', 'Checked: Sam, 2026-01-02', 'Conflicts: CHK-2', '', '', '   ', '\t',
  'A discount never reduces the total below zero.', '> **Proposed change**', '> A new wording', '- "vague": how?',
  'Steps:', '1. Open the cart.', 'Expected: Zero.', '```', '## CHK-9: inside a code block', 'é€ ✓ 😀',
  '<<<<<<< HEAD', '=======', '>>>>>>> branch', '  trailing spaces  ', 'Status: aproved', '## CHK-1: used twice',
];

function document(next: () => number): string {
  const count = Math.floor(next() * 30);
  const pick = () => PIECES[Math.floor(next() * PIECES.length)]!;
  const ending = () => (next() < 0.25 ? '\r\n' : '\n');
  let text = next() < 0.1 ? '\uFEFF' : '';
  for (let i = 0; i < count; i++) text += pick() + (i === count - 1 && next() < 0.3 ? '' : ending());
  return text;
}

/** True when every line of `before` is still in `after`, in the same order. */
function keepsEveryLine(before: string[], after: string[]): boolean {
  let at = 0;
  for (const line of after) if (line === before[at]) at++;
  return at === before.length;
}

const lines = (text: string) => text.split(/\r\n|\n/);

describe('random documents', () => {
  it('print back exactly as they were read', () => {
    const next = random(1);
    for (let i = 0; i < 500; i++) {
      const text = document(next);
      expect(printDoc(parseDoc(text)), JSON.stringify(text)).toBe(text);
      expect(printRules(parseRules(text)), JSON.stringify(text)).toBe(text);
      expect(printCases(parseCases(text)), JSON.stringify(text)).toBe(text);
    }
  });

  it('never lose a line of a rules file when something is added to it', () => {
    const next = random(2);
    for (let i = 0; i < 300; i++) {
      const text = document(next);
      const file = parseRules(text);
      const id = file.rules[0]?.id;
      const adds = [
        (f: typeof file) => addRule(f, { id: 'ZZ-1', title: 'New rule', wording: 'New wording.', source: 'x' }),
        (f: typeof file) => addOpenQuestion(f, 'A new question?'),
        (f: typeof file) => (id ? addChecked(f, id, { name: 'Ann', date: '2026-12-03' }) : f),
        (f: typeof file) => (id && f.rules[0]!.proposedChange === undefined ? addProposedChange(f, id, 'Changed.') : f),
      ];
      for (const add of adds) {
        const after = printRules(add(file));
        expect(keepsEveryLine(lines(text), lines(after)), `${JSON.stringify(text)}\n->\n${JSON.stringify(after)}`).toBe(true);
      }
    }
  });

  it('change at most one line when conflicts are set', () => {
    const next = random(5);
    for (let i = 0; i < 300; i++) {
      const text = document(next);
      const file = parseRules(text);
      if (!file.rules[0]) continue;
      const after = parseRules(printRules(setConflicts(file, file.rules[0].id, ['ZZ-1'])));
      expect(Math.abs(lines(printRules(after)).length - lines(text).length), JSON.stringify(text)).toBeLessThanOrEqual(1);
    }
  });

  it('leave the file they were given as it was', () => {
    const next = random(6);
    for (let i = 0; i < 100; i++) {
      const text = document(next);
      const file = parseRules(text);
      addRule(file, { id: 'ZZ-1', title: 'T', wording: 'w' });
      if (file.rules[0]) setStatus(file, file.rules[0].id, 'retired');
      expect(printRules(file), JSON.stringify(text)).toBe(text);
    }
  });

  it('change at most one line when a status changes', () => {
    const next = random(3);
    for (let i = 0; i < 300; i++) {
      const text = document(next);
      const file = parseRules(text);
      if (!file.rules[0]) continue;
      const after = lines(printRules(setStatus(file, file.rules[0].id, 'approved')));
      const before = lines(text);
      const changed = after.length === before.length ? after.filter((line, n) => line !== before[n]).length : -1;
      // Either one line was replaced, or one was added where there was no Status line.
      expect(changed === 1 || changed === 0 || after.length === before.length + 1, JSON.stringify(text)).toBe(true);
      if (after.length === before.length + 1) expect(keepsEveryLine(before, after)).toBe(true);
    }
  });

  it('never lose a line of a cases file when a case is added or a status changes', () => {
    const next = random(4);
    for (let i = 0; i < 300; i++) {
      const text = document(next);
      const file = parseCases(text);
      const after = printCases(
        addCase(file, { id: 'CASE-999', title: 'New', rules: ['ZZ-1'], type: 'normal', preconditions: [], steps: ['Do it.'], expected: 'Done.' }),
      );
      expect(keepsEveryLine(lines(text), lines(after)), JSON.stringify(text)).toBe(true);
      if (file.cases[0]) {
        const changed = printCases(setCaseStatus(file, file.cases[0].id, 'approved'));
        expect(Math.abs(lines(changed).length - lines(text).length)).toBeLessThanOrEqual(1);
      }
    }
  });
});
