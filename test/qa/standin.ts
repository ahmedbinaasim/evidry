// A stand-in for a good model, for the three sample projects. It answers from what the samples
// are known to hold (samples/expected) and from the quotes written below, which are copied from
// the sample documents. Its replies were recorded into test/qa/recordings, and the tests play them
// back: they show that Evidry reads, checks and writes the way it should when a model answers well,
// not what a real model does. Real models are tried in T31.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { Transport } from '../../src/model/types.js';

export const samples = fileURLToPath(new URL('../../samples/', import.meta.url));

interface Expected {
  document: string;
  rules: Record<string, { says: string }>;
  open_questions: string[];
  conflicts: string[][];
}

export interface Sample {
  name: string;
  document: string;
  feature: string;
  prefix: string;
  /** Rules the code obeys or breaks, in the order of the document, with the words they come from. */
  rules: { key: string; title: string; quote: string }[];
  /** The statements that contradict each other, with the words they come from. */
  contradicting: { title: string; quote: string }[];
  question: { text: (statement: string) => string; quote: string };
  expected: Expected;
}

const expectedOf = (name: string) =>
  parse(readFileSync(join(samples, 'expected', `${name}.yaml`), 'utf8')) as Expected;

const asked = (statement: string) => `"${statement.replace(/\.$/, '')}": how much, and by what measure?`;

export const SAMPLES: Sample[] = [
  {
    name: 'shop-ts',
    document: 'docs/checkout.md',
    feature: 'checkout',
    prefix: 'CHK',
    rules: [
      { key: 'subtotal', title: 'Subtotal', quote: 'The subtotal is the sum of price times quantity over every line in the cart.' },
      { key: 'quantity', title: 'Quantity', quote: 'A quantity must be a whole number of at least 1. Any other quantity is rejected.' },
      { key: 'discount-floor', title: 'Discount floor', quote: 'A discount never reduces the amount below zero, whatever percentage is entered.' },
      { key: 'free-shipping', title: 'Free shipping', quote: 'Shipping is free when the amount left after the discount is 5000 cents or more.' },
      { key: 'empty-cart', title: 'Empty cart', quote: 'An empty cart costs nothing: no shipping is charged.' },
    ],
    contradicting: [
      { title: 'Wrapping per item', quote: 'Gift wrapping costs 200 cents for each item that is wrapped.' },
      { title: 'Wrapping per order', quote: 'Gift wrapping costs 200 cents per order, however many items are wrapped.' },
    ],
    question: { text: asked, quote: 'Large orders should ship faster.' },
    expected: expectedOf('shop-ts'),
  },
  {
    name: 'booking-js',
    document: 'docs/booking.md',
    feature: 'booking',
    prefix: 'BKG',
    rules: [
      { key: 'guests', title: 'Number of guests', quote: 'A booking is for at least 1 guest and at most the number the room holds. Any other number of guests is rejected.' },
      { key: 'dates', title: 'Dates', quote: 'The check-out day must be later than the check-in day.' },
      { key: 'no-double-booking', title: 'No double booking', quote: 'A room cannot be booked twice for the same night.' },
      { key: 'price', title: 'Price', quote: 'The price is the nightly rate times the number of nights.' },
      { key: 'long-stay', title: 'Long stay', quote: 'Stays of 7 nights or more get 10 percent off.' },
      { key: 'cancellation', title: 'Cancelling', quote: 'Cancelling 7 or more days before check-in is free. Cancelling later costs one night at the nightly rate.' },
    ],
    contradicting: [
      { title: 'Reference of 6', quote: 'A booking reference is 6 characters long.' },
      { title: 'Reference of 8', quote: 'Booking references are 8 characters long.' },
    ],
    question: { text: asked, quote: 'The confirmation should be sent quickly.' },
    expected: expectedOf('booking-js'),
  },
  {
    name: 'library-py',
    document: 'docs/loans.md',
    feature: 'loans',
    prefix: 'LIB',
    rules: [
      { key: 'loan-length', title: 'Loan length', quote: 'A loan lasts 21 days.' },
      { key: 'loan-limit', title: 'Loan limit', quote: 'A member may have at most 5 books on loan at a time.' },
      { key: 'owing', title: 'Owing', quote: 'A member who owes 1000 cents or more cannot borrow.' },
      { key: 'late-fee', title: 'Late fee', quote: 'The late fee is 25 cents for each day after the due date. A book returned on or before the due date costs nothing.' },
      { key: 'fee-cap', title: 'Fee cap', quote: 'The late fee for a book is never more than the price of the book.' },
    ],
    contradicting: [
      { title: 'Renew once', quote: 'A loan can be renewed once.' },
      { title: 'Renew twice', quote: 'A member may renew the same loan twice.' },
    ],
    question: { text: asked, quote: 'Popular books should have shorter loans.' },
    expected: expectedOf('library-py'),
  },
];

/** The wording of a rule: what the sample's answers say, as a full sentence. */
export const wordingOf = (says: string) => (/[.!?]$/.test(says) ? says : `${says}.`);

/** Rules as the prompts list them: `CHK-1 (proposed): wording`, or `CHK-1: wording`. */
function listed(prompt: string): { id: string; wording: string }[] {
  return [...prompt.matchAll(/^([A-Z][A-Z0-9]*-\d+)(?: \(\w+\))?: (.*)$/gm)].map((m) => ({ id: m[1]!, wording: m[2]! }));
}

/**
 * Cases as a model that writes them well, and a little carelessly, would: two for each rule listed,
 * and for the first three rules one case that the checks must catch (a repeat, a placeholder, a case
 * that contradicts its rule).
 */
function casesFor(rules: { id: string; wording: string }[]) {
  const base = (id: string, wording: string, extra: Partial<{ title: string; steps: string[]; expected: string; type: string }> = {}) => ({
    rules: [id],
    title: `Typical values for ${id}`,
    type: 'normal',
    preconditions: ['The system is in its starting state, with no earlier activity.'],
    steps: [`Prepare typical values for this rule: ${wording}`, 'Carry out the action the rule describes.'],
    expected: `The outcome is exactly what the rule says: ${wording}`,
    ...extra,
  });
  return rules.flatMap(({ id, wording }, i) => [
    base(id, wording),
    ...(i === 0 ? [base(id, wording, { title: `Typical values for ${id} (repeat)`, steps: [`Prepare other typical values for this rule: ${wording}`, 'Carry out the action the rule describes.'] })] : []),
    ...(i === 1 ? [base(id, wording, { title: `Edge value for ${id}`, type: 'boundary', steps: ['Prepare a value of TBD for the rule.', 'Carry out the action.'] })] : []),
    ...(i === 2 ? [base(id, wording, { title: `Opposite of ${id} (contradicts)`, type: 'invalid input', expected: `The opposite of the rule happens: not (${wording})` })] : []),
    ...(i >= 3 ? [base(id, wording, { title: `Edge value for ${id}`, type: 'boundary', steps: [`Prepare a value exactly at the limit in this rule: ${wording}`, 'Carry out the action the rule describes.'] })] : []),
  ]);
}

/** A transport that answers like a model that reads the sample documents well. */
export function standIn(sample: Sample): Transport {
  const statements = [
    ...sample.rules.map((r) => ({ title: r.title, wording: wordingOf(sample.expected.rules[r.key]!.says), quote: r.quote })),
    ...sample.contradicting.map((c, i) => ({ title: c.title, wording: sample.expected.conflicts[0]![i]!, quote: c.quote })),
  ];
  return {
    async send(request) {
      const usage = { inputTokens: Math.ceil(request.prompt.length / 3), outputTokens: 400 };
      if (request.purpose === 'rules') {
        const have = listed(request.prompt);
        const reply = {
          feature: sample.feature,
          prefix: sample.prefix,
          rules: statements.map((s) => ({
            ...s,
            existing: have.find((h) => h.wording === s.wording)?.id ?? null,
            changed: false,
          })),
          questions: [{ text: sample.question.text(sample.expected.open_questions[0]!), quote: sample.question.quote }],
        };
        return { text: JSON.stringify(reply), object: reply, usage, finishReason: 'stop' };
      }
      if (request.purpose === 'conflicts') {
        const [a, b] = sample.expected.conflicts[0]!.map((wording) => listed(request.prompt).find((r) => r.wording === wording)!.id);
        const reply = { conflicts: [{ a, b, reason: 'They give different values for the same thing.' }] };
        return { text: JSON.stringify(reply), object: reply, usage, finishReason: 'stop' };
      }
      if (request.purpose === 'cases') {
        const cases = casesFor(listed(request.prompt.split('Existing cases:')[0]!));
        const reply = { cases };
        return { text: JSON.stringify(reply), object: reply, usage, finishReason: 'stop' };
      }
      if (request.purpose === 'case-check') {
        const checks = [...request.prompt.matchAll(/^(C\d+)\n(?:Rule .*\n)+Case: .*$/gm)].map((m) => {
          const bad = m[0].includes('(contradicts)');
          return {
            id: m[1]!, matchesRule: !bad, concrete: true, observable: true,
            reason: bad ? 'The expected result says the opposite of the rule.' : 'It tests the rule.',
          };
        });
        const reply = { checks };
        return { text: JSON.stringify(reply), object: reply, usage, finishReason: 'stop' };
      }
      if (request.purpose === 'duplicates') {
        const fresh = [...request.prompt.split('Existing cases:')[0]!.matchAll(/^(C\d+) \[([^\]]*)\] (.*?):/gm)].map((m) => ({ label: m[1]!, rules: m[2]!, title: m[3]! }));
        const duplicates = fresh
          .filter((c) => c.title.includes('(repeat)'))
          .map((c) => ({ id: c.label, of: fresh.find((d) => d.rules === c.rules && !d.title.includes('(repeat)'))!.label }));
        const reply = { duplicates };
        return { text: JSON.stringify(reply), object: reply, usage, finishReason: 'stop' };
      }
      throw new Error(`The stand-in does not know ${request.purpose}`);
    },
  };
}
