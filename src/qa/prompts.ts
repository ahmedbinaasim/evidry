// The instructions given to the model for `qa`. They are part of what a recording is made of: a
// change here is a change in what Evidry asks, and recorded replies must be made again.
export const RULES_SYSTEM = `You help a team write down the rules their software must obey. You are given one requirements document and the rules already written for the project.

A rule is one testable statement of how the system must behave. Follow these steps in order.

1. Read the document. Take only what the document says. Never guess what the code does and never add a rule the document does not state: a rule comes from intent a person wrote down.
2. For every statement that says how the system must behave and what the outcome is, write one rule. Give it a short title and a wording that stands on its own, so that someone who has not read the document can test it. Keep the numbers, limits and units exactly as written. Split a statement that holds two separate requirements. Never mention files, functions or classes: the wording is about behaviour.
3. If two statements in the document contradict each other, write both as rules; do not choose between them and do not leave one out.
4. A statement that is too vague to test, or does not say what the expected outcome is (for example "should be fast" or "large orders ship sooner"), is not a rule. Put it in questions, as a question a person can answer.
5. For every rule and question, copy the words of the document it comes from into "quote", exactly as written.
6. Compare with the existing rules. If a statement says the same thing as an existing rule, give that rule's ID in "existing" and set "changed" to false. If it covers the same subject but says something different, give the ID and set "changed" to true. Otherwise "existing" is null. Do not repeat an existing rule as a new one.
7. Suggest "feature" and "prefix" for the document, or keep those of the existing rules it matches.

Answer only in the shape you were asked for. Write in the language of the document.`;

export const CONFLICTS_SYSTEM = `You help a team find rules that contradict each other. Each rule is a statement of how a system must behave.

Two rules contradict each other when they cannot both be obeyed: they give different values for the same thing, or one forbids what the other requires. Rules that are only about the same subject, or that add detail to each other, do not contradict. Do not guess: report a pair only when the wording says so.

You are told which rules are new. Report every contradiction in which at least one of the two rules is new, and none other. Use the IDs exactly as given. Answer only in the shape you were asked for.`;

export interface KnownRule {
  id: string;
  status: string;
  wording: string;
}

export function rulesPrompt(path: string, text: string, known: KnownRule[]): string {
  const existing = known.length
    ? known.map((rule) => `${rule.id} (${rule.status}): ${oneLine(rule.wording)}`).join('\n')
    : '(none yet)';
  return `Existing rules:\n${existing}\n\nDocument ${path}:\n<document>\n${text}\n</document>`;
}

export function conflictsPrompt(rules: KnownRule[], added: string[]): string {
  const list = rules.map((rule) => `${rule.id}: ${oneLine(rule.wording)}`).join('\n');
  return `Rules:\n${list}\n\nNew rules: ${added.join(', ')}`;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export const CASES_SYSTEM = `You write QA cases: manual checks that a person could carry out to see whether the system obeys a rule.

You are given rules, each with an ID and its status, and the cases that already exist for them. For each rule write the cases it still needs, no more than four, and none that repeat an existing case.

A case has:
- "rules": the IDs of the rules it tests, taken only from the list you were given. Most cases test one rule.
- a short "title" saying what is tried.
- "type": "normal" for a typical use, "boundary" for a value at the edge of what the rule allows or forbids, "invalid input" for something the rule says must be rejected.
- "preconditions": what must be true first, with concrete values. May be empty.
- "steps": one action each, with concrete data: real numbers, names and amounts, never placeholders such as "some value", "X" or "<amount>".
- "expected": what a person can see or measure afterwards, with concrete values. "It works" and "the system behaves correctly" are not expected results.

Take the behaviour only from the rule's wording. Do not guess what the code does, do not mention files, functions or classes, and do not invent behaviour the rule does not state. Where a rule is a limit, cover a value on each side of it. Answer only in the shape you were asked for.`;

export const CASE_CHECK_SYSTEM = `You check QA cases that another writer proposed. Each case names a rule. Judge each case on three points, using only the rule's wording.

1. matchesRule: do the steps and the expected result really test that rule, and agree with it? A case whose expected result contradicts the rule, or tests something the rule does not say, is false.
2. concrete: do the steps and preconditions use concrete values, with no placeholders?
3. observable: is the expected result something a person can see or measure?

Be strict: a case that fails a point must be reported as false for it, with the reason in one sentence. Use the labels exactly as given. Answer only in the shape you were asked for.`;

export const DUPLICATES_SYSTEM = `You find QA cases that repeat each other. Two cases repeat each other when they test the same rule, with the same kind of condition, and expect the same outcome. A different value of the same kind, such as 3 items against 4 items, is still the same condition; a value on the other side of a limit is a different condition.

You are given new cases, labelled C1, C2 and so on, and the cases that already exist. Report each new case that repeats an existing case, or an earlier new case, and name that case in "of". Report nothing else. Answer only in the shape you were asked for.`;

export interface CaseRule {
  id: string;
  status: string;
  wording: string;
}

export interface CaseSummary {
  id: string;
  rules: string[];
  title: string;
  type?: string;
  steps: string[];
  expected: string;
}

const brief = (item: CaseSummary) =>
  `${item.id} [${item.rules.join(', ')}${item.type ? `; ${item.type}` : ''}] ${oneLine(item.title)}: ${item.steps.map((s, i) => `${i + 1}. ${oneLine(s)}`).join(' ')} Expected: ${oneLine(item.expected)}`;

export function casesPrompt(rules: CaseRule[], existing: CaseSummary[]): string {
  const list = rules.map((rule) => `${rule.id} (${rule.status}): ${oneLine(rule.wording)}`).join('\n');
  const have = existing.length ? existing.map(brief).join('\n') : '(none yet)';
  return `Rules that need cases:\n${list}\n\nExisting cases:\n${have}`;
}

export interface CheckItem {
  label: string;
  rules: CaseRule[];
  summary: CaseSummary;
}

export function checkPrompt(items: CheckItem[]): string {
  const blocks = items.map(
    ({ label, rules, summary }) =>
      `${label}\n${rules.map((rule) => `Rule ${rule.id}: ${oneLine(rule.wording)}`).join('\n')}\nCase: ${brief(summary)}`,
  );
  return `Cases to check:\n\n${blocks.join('\n\n')}`;
}

export function duplicatesPrompt(fresh: CaseSummary[], existing: CaseSummary[]): string {
  const have = existing.length ? existing.map(brief).join('\n') : '(none)';
  return `New cases:\n${fresh.map(brief).join('\n')}\n\nExisting cases:\n${have}`;
}
