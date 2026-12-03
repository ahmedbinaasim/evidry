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
