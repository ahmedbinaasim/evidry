// The instructions given to the model for `unit`. They are part of what a recording is made of: a
// change here is a change in what Evidry asks, and recorded replies must be made again.

export const MATCH_SYSTEM = `You help a team connect their code to the rules it must obey. You are given functions and a list of rules, each with an ID and its wording.

For each function say which of the listed rules it is meant to obey, judging from what the function does and what the rule says. Use only IDs from the list. A function that no rule is about gets an empty list. Do not guess: name a rule only when the function plainly carries out that behaviour. Answer only in the shape you were asked for.`;

export const TESTS_SYSTEM = `You write unit tests for one function, in the language and test framework of the project.

You are given the function, files closely related to it, the rules it should obey, and QA cases for those rules. Follow these steps.

1. Test behaviour that the rules and cases state, using their numbers and limits. A rule's test must fail when the code breaks that rule: put the rule's expected value in the assertion.
2. Use the QA cases as scenarios where they apply. Add other tests only for behaviour the function plainly has.
3. A test for no rule records what the code does now. Give it an empty "rules" list.
4. Every test is one top-level test with a name that is unique. No describe blocks, no shared state between tests, no random values, no clocks, no network, no files outside a temporary folder.
5. Every test checks a concrete value with an exact assertion. Never assert only a type, that something is defined, or that nothing was thrown, unless that is the rule.
6. Write at most eight tests. Keep each short. Put imports and setup that all tests need in "header", once; never repeat them in a test.
7. Never change the code under test and never mock it.

Answer only in the shape you were asked for.`;

export const REPAIR_SYSTEM = `You repair a test that could not run. The test was written to check a rule; the way it was set up is what failed.

You are given the test, the header it runs under, and what the test runner reported. Fix only what stops it running: imports, setup, mocks, test data setup. Never change an expected value, an assertion or the name of the test: the test has not yet shown what the code does, and changing what it expects would make it prove nothing. Answer with the whole repaired test and the header.`;

export interface FunctionBrief {
  label: string;
  code: string;
}

export interface RuleBrief {
  id: string;
  status: string;
  wording: string;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export const rulesList = (rules: RuleBrief[]) =>
  rules.length ? rules.map((r) => `${r.id} (${r.status}): ${oneLine(r.wording)}`).join('\n') : '(none)';

export function matchPrompt(functions: FunctionBrief[], rules: RuleBrief[]): string {
  const code = functions.map((f) => `Function ${f.label}:\n<code>\n${f.code}\n</code>`).join('\n\n');
  return `Rules:\n${rulesList(rules)}\n\n${code}`;
}

export interface CaseBrief {
  id: string;
  rules: string[];
  title: string;
  steps: string[];
  expected: string;
}

export interface TestsPromptInput {
  label: string;
  code: string;
  related: { path: string; text: string }[];
  rules: RuleBrief[];
  cases: CaseBrief[];
  framework: string;
  testFile: string;
  /** Names of tests that already exist, so that they are not written again. */
  existing: string[];
}

export function testsPrompt(input: TestsPromptInput): string {
  const related = input.related.map((f) => `File ${f.path}:\n<file>\n${f.text}\n</file>`).join('\n\n') || '(none)';
  const cases =
    input.cases.map((c) => `${c.id} (${c.rules.join(', ')}) ${c.title}: ${c.steps.join(' ')} Expected: ${oneLine(c.expected)}`).join('\n') || '(none)';
  const names = input.existing.length ? input.existing.map((n) => `- ${n}`).join('\n') : '(none)';
  return [
    `Framework: ${input.framework}. The tests go in ${input.testFile}.`,
    `Function ${input.label}:\n<code>\n${input.code}\n</code>`,
    `Related files:\n${related}`,
    `Rules:\n${rulesList(input.rules)}`,
    `QA cases:\n${cases}`,
    `Tests that already exist, which must not be written again:\n${names}`,
  ].join('\n\n');
}

export function repairPrompt(input: { header: string; code: string; reported: string; framework: string }): string {
  return `Framework: ${input.framework}.\n\nHeader:\n<code>\n${input.header}\n</code>\n\nTest:\n<code>\n${input.code}\n</code>\n\nThe runner reported:\n<output>\n${input.reported}\n</output>`;
}

export const BREAK_SYSTEM = `You help check that a test really proves a rule. You are given one rule and the code that is meant to carry it out. Write one small change to the code that makes the code break that rule, and nothing else.

- The change must break this rule only: other behaviour stays as it was, and the code stays valid and still runs.
- Change a value, an operator, a condition or a returned value that the rule is about. Do not delete the function, throw an error everywhere, or change what other rules say.
- "find" is text copied exactly from the code you were given, which appears once in its file. "replace" is what it becomes.
- If no small change can break exactly this rule, say it is not possible and why. Do not guess.

Answer only in the shape you were asked for.`;

export function breakPrompt(rule: RuleBrief, targets: { file: string; label: string; code: string }[]): string {
  const code = targets.map((t) => `Function ${t.label} in file ${t.file}:\n<code>\n${t.code}\n</code>`).join('\n\n');
  return `Rule ${rule.id}: ${oneLine(rule.wording)}\n\n${code}`;
}

export const FAILURE_SYSTEM = `You judge a test that fails, using only the rule's own wording. You are given one or more approved rules, the test, and what the test runner reported.

Decide whether the test states the rule correctly: its inputs are valid for the rule, and the value it expects is what the rule says, not what the code happens to do. Work the expected value out from the rule yourself, step by step, before you answer. If the test expects something the rule does not say, uses inputs the rule does not cover, or tests only part of what the rule needs, it does not state the rule correctly. Do not judge the code: it may be right or wrong. Answer only in the shape you were asked for.`;

export function failurePrompt(input: { rules: RuleBrief[]; code: string; reported: string }): string {
  return `Rules:\n${rulesList(input.rules)}\n\nTest:\n<code>\n${input.code}\n</code>\n\nThe runner reported:\n<output>\n${input.reported}\n</output>`;
}
