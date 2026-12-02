import { describe, expect, it } from 'vitest';
import {
  addChecked, addOpenQuestion, addProposedChange, addRule, approvedRules, findRule, newRulesFile,
  parseRules, printRules, setConflicts, setStatus,
} from '../../src/files/rules.js';

/** The example from spec section 5, with a second rule. */
const EXAMPLE = `# Checkout rules

## CHK-4: Discounts are capped at 100%
Status: approved
Source: docs/checkout.md, "Discounts"

A discount never reduces the total below zero, whatever percentage is entered.

## CHK-5: Shipping is free from 50
Status: proposed

An order of 50 or more ships free.

## Open questions

- "Large orders ship faster": how large, how much faster?
`;

describe('reading a rules file', () => {
  it('reads the example in the spec', () => {
    const file = parseRules(EXAMPLE);
    expect(file.problems).toEqual([]);
    expect(file.warnings).toEqual([]);
    expect(file.rules.map((r) => [r.id, r.title, r.status])).toEqual([
      ['CHK-4', 'Discounts are capped at 100%', 'approved'],
      ['CHK-5', 'Shipping is free from 50', 'proposed'],
    ]);
    expect(file.rules[0]).toMatchObject({
      source: 'docs/checkout.md, "Discounts"',
      wording: 'A discount never reduces the total below zero, whatever percentage is entered.',
    });
    expect(file.openQuestions).toEqual(['"Large orders ship faster": how large, how much faster?']);
    expect(approvedRules(file).map((r) => r.id)).toEqual(['CHK-4']);
    expect(printRules(file)).toBe(EXAMPLE);
  });

  it('reads checks, conflicts and a proposed change, and keeps them out of the wording', () => {
    const file = parseRules(`## A-1: Rule
Status: approved
Checked: Ahmed Bin Asim, 2026-12-03
Checked: Sam, 2026-12-04
Conflicts: A-2, B-7

The wording
over two lines.

> **Proposed change**
> The new wording
> over two lines.

## A-2: Other
Status: retired

Old.
`);
    expect(file.warnings).toEqual([]);
    expect(file.rules[0]).toMatchObject({
      wording: 'The wording\nover two lines.',
      proposedChange: 'The new wording\nover two lines.',
      conflicts: ['A-2', 'B-7'],
      checked: [
        { name: 'Ahmed Bin Asim', date: '2026-12-03' },
        { name: 'Sam', date: '2026-12-04' },
      ],
    });
    expect(file.rules[1]!.status).toBe('retired');
  });

  it('accepts the field names and statuses however they are capitalised', () => {
    const file = parseRules('## A-1: R\nstatus: Approved\nSOURCE: x\n\nw\n');
    expect(file.rules[0]).toMatchObject({ status: 'approved', source: 'x' });
  });

  it('allows a blank line between the heading and the fields', () => {
    const file = parseRules('## A-1: R\n\nStatus: approved\n\nw\n');
    expect(file.rules[0]).toMatchObject({ status: 'approved', wording: 'w' });
  });

  it('does not take wording that looks like a field for a field', () => {
    const file = parseRules('## A-1: R\nStatus: approved\n\nSource: the wording itself says this\n');
    expect(file.rules[0]!.source).toBeUndefined();
    expect(file.rules[0]!.wording).toBe('Source: the wording itself says this');
  });

  it('leaves other sections alone, and headings in code blocks', () => {
    const file = parseRules('# T\n\nIntro\n\n## Notes\n\n## A-1: R\nStatus: approved\n\nw\n\n```\n## A-2: not a rule\n```\n');
    expect(file.rules.map((r) => r.id)).toEqual(['A-1']);
    expect(file.rules[0]!.wording).toContain('## A-2: not a rule');
  });

  describe('stopping the user for what could change what a rule means', () => {
    it.each([
      ['a misspelt status', '## A-1: R\nStatus: aproved\n\nw\n', /not a status/],
      ['two statuses', '## A-1: R\nStatus: approved\nStatus: proposed\n\nw\n', /two Status lines/],
      ['an ID used twice', '## A-1: R\nStatus: approved\n\nw\n\n## A-1: Again\nStatus: approved\n\nv\n', /A-1 is used twice: lines 1 and 6/],
      ['merge conflict markers', '## A-1: R\n<<<<<<< HEAD\nStatus: approved\n=======\nStatus: proposed\n>>>>>>> x\n', /conflict markers/],
    ])('for %s', (_name, text, message) => {
      expect(parseRules(text).problems.join('\n')).toMatch(message);
    });
  });

  describe('saying what is odd without stopping', () => {
    it.each([
      ['no status, which counts as proposed', '## A-1: R\n\nw\n', /no Status line/],
      ['no wording', '## A-1: R\nStatus: approved\n', /no wording/],
      ['a check with no date', '## A-1: R\nStatus: approved\nChecked: Sam\n\nw\n', /not "name, YYYY-MM-DD"/],
      ['a conflict that is not an ID', '## A-1: R\nStatus: approved\nConflicts: nonsense\n\nw\n', /not a rule ID/],
    ])('for %s', (_name, text, message) => {
      const file = parseRules(text);
      expect(file.problems).toEqual([]);
      expect(file.warnings.join('\n')).toMatch(message);
    });

    it('treats a rule with no status as proposed', () => {
      expect(parseRules('## A-1: R\n\nw\n').rules[0]!.status).toBe('proposed');
    });
  });
});

describe('changing a rules file', () => {
  const lines = (file: ReturnType<typeof parseRules>) => printRules(file).split('\n');

  it('approves a rule by changing only its Status line', () => {
    const file = setStatus(parseRules(EXAMPLE), 'CHK-5', 'approved');
    expect(printRules(file)).toBe(EXAMPLE.replace('Status: proposed', 'Status: approved'));
    expect(findRule(file, 'CHK-5')!.status).toBe('approved');
  });

  it('keeps how the person wrote the Status line', () => {
    const file = setStatus(parseRules('## A-1: R\nSTATUS:   proposed\n\nw\n'), 'A-1', 'retired');
    expect(printRules(file)).toBe('## A-1: R\nSTATUS:   retired\n\nw\n');
  });

  it('adds a Status line to a rule that has none', () => {
    const file = setStatus(parseRules('## A-1: R\n\nw\n'), 'A-1', 'approved');
    expect(printRules(file)).toBe('## A-1: R\nStatus: approved\n\nw\n');
  });

  it('adds a check under the other fields', () => {
    const file = addChecked(parseRules(EXAMPLE), 'CHK-4', { name: 'Sam', date: '2026-12-03' });
    expect(printRules(file)).toBe(
      EXAMPLE.replace('Source: docs/checkout.md, "Discounts"\n', 'Source: docs/checkout.md, "Discounts"\nChecked: Sam, 2026-12-03\n'),
    );
    expect(findRule(file, 'CHK-4')!.checked).toEqual([{ name: 'Sam', date: '2026-12-03' }]);
    expect(() => addChecked(file, 'CHK-4', { name: 'Sam', date: 'yesterday' })).toThrow(/not a date/);
  });

  it('adds, replaces and removes the conflicts of a rule', () => {
    let file = setConflicts(parseRules(EXAMPLE), 'CHK-5', ['CHK-4']);
    expect(findRule(file, 'CHK-5')!.conflicts).toEqual(['CHK-4']);
    file = setConflicts(file, 'CHK-5', ['CHK-4', 'CHK-9']);
    expect(findRule(file, 'CHK-5')!.conflicts).toEqual(['CHK-4', 'CHK-9']);
    file = setConflicts(file, 'CHK-5', []);
    expect(printRules(file)).toBe(EXAMPLE);
    expect(() => setConflicts(file, 'CHK-5', ['nope'])).toThrow(/not a rule ID/);
  });

  it('adds a proposed change under the rule, leaving the wording in force', () => {
    const file = addProposedChange(parseRules(EXAMPLE), 'CHK-4', 'A discount is capped at 90%.');
    expect(printRules(file)).toBe(
      EXAMPLE.replace(
        'entered.\n\n## CHK-5',
        'entered.\n\n> **Proposed change**\n> A discount is capped at 90%.\n\n## CHK-5',
      ),
    );
    expect(findRule(file, 'CHK-4')).toMatchObject({
      proposedChange: 'A discount is capped at 90%.',
      wording: 'A discount never reduces the total below zero, whatever percentage is entered.',
      status: 'approved',
    });
    expect(() => addProposedChange(file, 'CHK-4', 'Again')).toThrow(/already has/);
  });

  it('adds open questions once, and creates the section when there is none', () => {
    let file = addOpenQuestion(parseRules(EXAMPLE), 'Fast delivery: how fast?');
    expect(file.openQuestions).toEqual(['"Large orders ship faster": how large, how much faster?', 'Fast delivery: how fast?']);
    expect(addOpenQuestion(file, 'Fast delivery: how fast?')).toBe(file);
    file = addOpenQuestion(parseRules('# T\n\n## A-1: R\nStatus: approved\n\nw\n'), 'Why?');
    expect(printRules(file)).toBe('# T\n\n## A-1: R\nStatus: approved\n\nw\n\n## Open questions\n\n- Why?\n');
  });

  describe('adding a rule', () => {
    it('puts it before the open questions', () => {
      const file = addRule(parseRules(EXAMPLE), {
        id: 'CHK-6', title: 'Tax is added', wording: 'Tax is added to the total.', source: 'docs/tax.md',
      });
      expect(printRules(file)).toBe(
        EXAMPLE.replace(
          '## Open questions',
          '## CHK-6: Tax is added\nStatus: proposed\nSource: docs/tax.md\n\nTax is added to the total.\n\n## Open questions',
        ),
      );
    });

    it('puts it at the end when there are no open questions, and starts an empty file', () => {
      expect(printRules(addRule(parseRules('# T\n\n## A-1: R\nStatus: approved\n\nw\n'), { id: 'A-2', title: 'S', wording: 'v' }))).toBe(
        '# T\n\n## A-1: R\nStatus: approved\n\nw\n\n## A-2: S\nStatus: proposed\n\nv\n',
      );
      expect(printRules(addRule(newRulesFile('Checkout'), { id: 'CHK-1', title: 'T', wording: 'w' }))).toBe(
        '# Checkout rules\n\n## CHK-1: T\nStatus: proposed\n\nw\n',
      );
      expect(printRules(addRule(parseRules(''), { id: 'A-1', title: 'T', wording: 'w' }))).toBe('## A-1: T\nStatus: proposed\n\nw\n');
    });

    it('refuses an ID that is taken, or not an ID', () => {
      expect(() => addRule(parseRules(EXAMPLE), { id: 'CHK-4', title: 'T', wording: 'w' })).toThrow(/already used/);
      expect(() => addRule(parseRules(EXAMPLE), { id: 'chk-9', title: 'T', wording: 'w' })).toThrow(/not a rule ID/);
    });

    it.each([
      ['a heading line in the wording', { title: 'T', wording: 'ok\n## CHK-9: sneaky\nStatus: approved' }],
      ['a merge marker in the wording', { title: 'T', wording: '<<<<<<< x' }],
      ['an empty wording', { title: 'T', wording: '  ' }],
      ['an empty title', { title: ' \n ', wording: 'w' }],
    ])('refuses %s', (_name, text) => {
      expect(() => addRule(parseRules(EXAMPLE), { id: 'CHK-9', ...text })).toThrow();
    });

    it('turns a title with line breaks into one line', () => {
      const file = addRule(parseRules(EXAMPLE), { id: 'CHK-9', title: 'A\nB', wording: 'w' });
      expect(findRule(file, 'CHK-9')!.title).toBe('A B');
    });
  });

  it('refuses to change a rule that is not there', () => {
    expect(() => setStatus(parseRules(EXAMPLE), 'CHK-99', 'approved')).toThrow(/no rule CHK-99/);
  });

  it('never loses a line when it adds something', () => {
    const start = lines(parseRules(EXAMPLE));
    const after = lines(
      addRule(addOpenQuestion(addProposedChange(addChecked(parseRules(EXAMPLE), 'CHK-4', { name: 'S', date: '2026-01-01' }), 'CHK-5', 'x'), 'q?'), {
        id: 'CHK-9', title: 'T', wording: 'w',
      }),
    );
    let at = 0;
    for (const line of after) if (line === start[at]) at++;
    expect(at).toBe(start.length);
  });
});

describe('a file that a person has edited by hand', () => {
  const HAND = [
    '\uFEFF# Checkout rules   ',
    '',
    'Notes by Sam, kept as they are.',
    '',
    '## CHK-4: Discounts are capped',
    'Status:   approved',
    'Reviewed in the Tuesday meeting.',
    '',
    '\tA discount never    reduces the total.  ',
    '',
    '## Appendix',
    '',
    'Some table:',
    '| a | b |',
    '',
  ].join('\r\n');

  it('keeps every byte it was not asked to change, whatever the endings and spacing', () => {
    const file = addRule(setStatus(parseRules(HAND), 'CHK-4', 'retired'), { id: 'CHK-5', title: 'T', wording: 'w' });
    const text = printRules(file);
    expect(text.startsWith('\uFEFF# Checkout rules   \r\n')).toBe(true);
    expect(text).toContain('Notes by Sam, kept as they are.\r\n');
    expect(text).toContain('Status:   retired\r\n');
    expect(text).toContain('\tA discount never    reduces the total.  \r\n');
    expect(text).toContain('| a | b |\r\n');
    // New lines use the file's endings.
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(findRule(file, 'CHK-4')!.wording).toBe('Reviewed in the Tuesday meeting.\n\n\tA discount never    reduces the total.');
  });
});
