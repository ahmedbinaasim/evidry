import { describe, expect, it } from 'vitest';
import { addCase, findCase, newCasesFile, parseCases, printCases, setCaseStatus } from '../../src/files/cases.js';

const EXAMPLE = `# Checkout cases

## CASE-7: Discount above 100 percent is capped
Rules: CHK-4
Status: approved
Type: boundary

Preconditions:
- A cart with one item priced 1000 cents.

Steps:
1. Apply a discount code worth 150 percent.
2. Open the payment page.

Expected: The total shown is 0 cents, not a negative amount.

## CASE-8: Plain order
Rules: CHK-1, CHK-2
Status: proposed
Type: normal
Depends on: CHK-2

Steps:
1. Buy one item priced 500 cents.

Expected:
The total is 500 cents.
It shows no discount line.
`;

describe('reading a cases file', () => {
  it('reads every part of a case', () => {
    const file = parseCases(EXAMPLE);
    expect(file.problems).toEqual([]);
    expect(file.warnings).toEqual([]);
    expect(file.cases[0]).toMatchObject({
      id: 'CASE-7',
      title: 'Discount above 100 percent is capped',
      rules: ['CHK-4'],
      status: 'approved',
      type: 'boundary',
      preconditions: ['A cart with one item priced 1000 cents.'],
      steps: ['Apply a discount code worth 150 percent.', 'Open the payment page.'],
      expected: 'The total shown is 0 cents, not a negative amount.',
    });
    expect(file.cases[1]).toMatchObject({
      rules: ['CHK-1', 'CHK-2'],
      dependsOn: ['CHK-2'],
      preconditions: [],
      expected: 'The total is 500 cents.\nIt shows no discount line.',
    });
    expect(printCases(file)).toBe(EXAMPLE);
  });

  it('does not take a step that starts like a field for a field', () => {
    const file = parseCases('## CASE-1: C\nRules: A-1\nStatus: approved\n\nSteps:\n1. Status: check the label\n\nExpected: x\n');
    expect(file.cases[0]).toMatchObject({ status: 'approved', steps: ['Status: check the label'] });
  });

  it.each([
    ['a misspelt status', '## CASE-1: C\nStatus: aproved\n', /not a status/],
    ['an ID used twice', '## CASE-1: C\nStatus: proposed\n\n## CASE-1: D\nStatus: proposed\n', /CASE-1 is used twice/],
    ['merge conflict markers', '## CASE-1: C\n<<<<<<< HEAD\n=======\n>>>>>>> x\n', /conflict markers/],
  ])('stops the user for %s', (_name, text, message) => {
    expect(parseCases(text).problems.join('\n')).toMatch(message);
  });

  it('says what is missing from a case without stopping', () => {
    const file = parseCases('## CASE-1: C\nStatus: proposed\nType: strange\n');
    expect(file.problems).toEqual([]);
    expect(file.warnings.join('\n')).toMatch(/names no rule/);
    expect(file.warnings.join('\n')).toMatch(/no steps/);
    expect(file.warnings.join('\n')).toMatch(/no expected result/);
    expect(file.warnings.join('\n')).toMatch(/not a case type/);
  });
});

describe('changing a cases file', () => {
  const made = {
    id: 'CASE-9', title: 'Free shipping from 50', rules: ['CHK-5'], type: 'boundary' as const,
    preconditions: ['A cart worth 5000 cents.'], steps: ['Open the cart.', 'Go to the shipping step.'],
    expected: 'Shipping costs 0 cents.',
  };

  it('adds a case after the others, as proposed, and changes nothing else', () => {
    const file = addCase(parseCases(EXAMPLE), { ...made, dependsOn: ['CHK-5'] });
    expect(printCases(file)).toBe(
      `${EXAMPLE}
## CASE-9: Free shipping from 50
Rules: CHK-5
Status: proposed
Type: boundary
Depends on: CHK-5

Preconditions:
- A cart worth 5000 cents.

Steps:
1. Open the cart.
2. Go to the shipping step.

Expected: Shipping costs 0 cents.
`,
    );
    expect(findCase(file, 'CASE-9')).toMatchObject({ status: 'proposed', dependsOn: ['CHK-5'], steps: made.steps });
    expect(file.warnings).toEqual([]);
  });

  it('starts a file', () => {
    const file = addCase(newCasesFile('Checkout'), made);
    expect(printCases(file).startsWith('# Checkout cases\n\n## CASE-9: ')).toBe(true);
    expect(file.cases).toHaveLength(1);
  });

  it('approves a case by changing only its Status line', () => {
    const file = setCaseStatus(parseCases(EXAMPLE), 'CASE-8', 'approved');
    expect(printCases(file)).toBe(EXAMPLE.replace('Status: proposed', 'Status: approved'));
  });

  it.each([
    ['an ID that is not a case ID', { id: 'CHK-1' }, /not a case ID/],
    ['an ID that is taken', { id: 'CASE-7' }, /already used/],
    ['no rule', { rules: [] }, /name a rule/],
    ['a rule that is not an ID', { rules: ['x'] }, /not a rule ID/],
    ['no steps', { steps: [] }, /have steps/],
    ['a heading in a step', { steps: ['## CASE-1: sneaky'] }, /break the file/],
  ])('refuses %s', (_name, change, message) => {
    expect(() => addCase(parseCases(EXAMPLE), { ...made, ...change })).toThrow(message);
  });

  it('refuses to change a case that is not there', () => {
    expect(() => setCaseStatus(parseCases(EXAMPLE), 'CASE-99', 'approved')).toThrow(/no case CASE-99/);
  });
});
