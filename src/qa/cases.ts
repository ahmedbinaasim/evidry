// `qa`, second half: QA cases (spec section 6). The model writes cases for rules that need them; the
// core keeps a case only if it names a rule, has no placeholders, passes a second check against its
// rule and is not a duplicate, and says why for each one it drops. Cases already in the files, approved
// or not, are never changed.
import { loadAll, nextIds, updateCases } from '../files/index.js';
import { addCase, type CaseType, type QaCase } from '../files/cases.js';
import type { Rule } from '../files/rules.js';
import type { ModelService } from '../model/index.js';
import { fingerprint, loadAllState, loadState, recordCase, staleCase, updateState } from '../state/index.js';
import {
  CASE_CHECK_SYSTEM, CASES_SYSTEM, casesPrompt, type CaseRule, type CaseSummary, checkPrompt,
  DUPLICATES_SYSTEM, duplicatesPrompt,
} from './prompts.js';
import { casesReply, checkReply, duplicatesReply } from './schema.js';
import { understood, type DroppedItem } from './rules.js';

export interface CasesResult {
  added: { id: string; title: string; rules: string[]; feature: string }[];
  /** Cases already in the files whose rules were reworded or removed since. They are not changed. */
  stale: string[];
  /** Rules that were left without cases, and why. */
  skipped: { rule: string; reason: string }[];
  dropped: DroppedItem[];
  costUsd: number;
  calls: number;
}

export interface CasesOptions {
  repository: string;
  service: ModelService;
  /** The features whose rules get cases: those of the documents that were read. */
  features: string[];
}

const PER_RULE = 4;
const RULES_PER_CALL = 12;
const CASE_TOKENS = 8000;
const CHECK_TOKENS = 4000;
const DUPLICATE_TOKENS = 2000;
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const BREAKS_FILE = /^(##(?!#)|<{7}|={7}|>{7})/;
const PLACEHOLDER = /<[^<>\n]{1,40}>|\{[^{}\n]{1,40}\}|\bTBD\b|\bTODO\b|\betc\.?(?!\w)|\b(some|any) (value|amount|number|input|data)\b|\bXXX\b/i;

const summary = (item: QaCase): CaseSummary => ({
  id: item.id, rules: item.rules, title: item.title, type: item.type, steps: item.steps, expected: item.expected,
});

const textOf = (file: { doc: { lines: string[] } }, item: { start: number; end: number }) =>
  file.doc.lines.slice(item.start, item.end).join('\n');

/** Why a case cannot be kept, judged without a model; undefined when it can. */
function flaw(item: { title: string; steps: string[]; preconditions: string[]; expected: string }): string | undefined {
  const parts = [item.title, ...item.preconditions, ...item.steps, item.expected].map(flat);
  if (!parts[0]) return 'it has no title';
  if (item.steps.length === 0 || item.steps.some((s) => !flat(s))) return 'it has no steps, or an empty one';
  if (item.steps.length > 15) return 'it has more than 15 steps; it should be split';
  if (!flat(item.expected)) return 'it has no expected result';
  if (parts.some((part) => part.length > 400)) return 'a part of it is over 400 characters';
  if (parts.some((part) => BREAKS_FILE.test(part))) return 'a line of it would break the cases file';
  if (parts.some((part) => PLACEHOLDER.test(part))) return 'it uses a placeholder instead of concrete data';
  return undefined;
}

/** What a case is, whatever its title or the order of its words: for exact repeats. */
const identity = (rules: string[], steps: string[], expected: string) =>
  fingerprint(`${[...rules].sort().join(',')}|${steps.join('|')}|${expected}`);

export async function proposeCases(options: CasesOptions): Promise<CasesResult> {
  const { repository, service } = options;
  const result: CasesResult = { added: [], stale: [], skipped: [], dropped: [], costUsd: 0, calls: 0 };
  const repo = loadAll(repository);
  const rules = new Map<string, { rule: Rule; feature: string }>();
  for (const [feature, file] of Object.entries(repo.rules)) for (const rule of file.rules) rules.set(rule.id, { rule, feature });
  const wordings = Object.fromEntries([...rules].map(([id, { rule }]) => [id, rule.wording]));
  const toCaseRule = (id: string): CaseRule => ({ id, status: rules.get(id)!.rule.status, wording: rules.get(id)!.rule.wording });

  // Cases that were written by hand, or before the state was kept, are remembered as they are now.
  const allCases = Object.entries(repo.cases).flatMap(([feature, file]) => file.cases.map((item) => ({ item, feature, file })));
  for (const { item, feature, file } of allCases) {
    if (Object.hasOwn(loadState(repository, feature).cases, item.id)) continue;
    const known = Object.fromEntries(item.rules.filter((id) => rules.has(id)).map((id) => [id, wordings[id]!]));
    updateState(repository, feature, (state) => recordCase(state, item.id, textOf(file, item), known));
  }

  const staleIds = new Set<string>();
  for (const { item, feature } of allCases) {
    if (item.status !== 'retired' && staleCase(loadState(repository, feature), item.id, wordings)) staleIds.add(item.id);
  }
  result.stale = [...staleIds].sort();

  // A rule needs cases when no case that is still current and not retired names it.
  const covered = new Set(
    allCases.filter(({ item }) => item.status !== 'retired' && !staleIds.has(item.id)).flatMap(({ item }) => item.rules),
  );
  const wanted: string[] = [];
  for (const feature of new Set(options.features)) {
    for (const rule of repo.rules[feature]?.rules ?? []) {
      if (rule.status === 'retired' || covered.has(rule.id)) continue;
      if (rule.conflicts.length > 0) result.skipped.push({ rule: rule.id, reason: 'it is in conflict with another rule' });
      else wanted.push(rule.id);
    }
  }
  if (wanted.length === 0) return result;

  // Cases that are still current. New cases are compared with those in the same feature files.
  const currentIn = allCases.filter(({ item }) => item.status !== 'retired' && !staleIds.has(item.id));
  const current = currentIn.map(({ item }) => item);
  const featureOf = (id: string) => rules.get(id)?.feature;
  const near = (ruleIds: string[]) => {
    const features = new Set(ruleIds.map(featureOf));
    return currentIn.filter(({ feature }) => features.has(feature)).map(({ item }) => item);
  };
  const candidates: {
    label: string; rules: string[]; title: string; type: CaseType; preconditions: string[]; steps: string[]; expected: string;
  }[] = [];
  const drop = (what: string, why: string) => result.dropped.push({ file: 'cases', what: flat(what).slice(0, 120), reason: why });

  // 1. Write.
  const perRule = new Map<string, number>();
  const seen = new Set(current.map((item) => identity(item.rules, item.steps, item.expected)));
  for (let at = 0; at < wanted.length; at += RULES_PER_CALL) {
    const batch = wanted.slice(at, at + RULES_PER_CALL);
    const reply = await service.call({
      purpose: 'cases',
      system: CASES_SYSTEM,
      prompt: casesPrompt(batch.map(toCaseRule), near(batch).map(summary)),
      schema: casesReply,
      maxOutputTokens: CASE_TOKENS,
    });
    result.calls++;
    result.costUsd += reply.costUsd;
    for (const made of understood(casesReply, reply.object, 'the cases').cases) {
      const ids = [...new Set(made.rules.map((id) => id.trim()))];
      const problem = ids.length === 0 ? 'it names no rule'
        : ids.some((id) => !batch.includes(id)) ? `it names a rule that was not on the list: ${ids.join(', ')}`
        : flaw(made);
      if (problem) { drop(made.title, problem); continue; }
      const key = identity(ids, made.steps.map(flat), flat(made.expected));
      if (seen.has(key)) { drop(made.title, 'it repeats another case exactly'); continue; }
      if (ids.some((id) => (perRule.get(id) ?? 0) >= PER_RULE)) { drop(made.title, `${ids.find((id) => (perRule.get(id) ?? 0) >= PER_RULE)} already has ${PER_RULE} new cases`); continue; }
      seen.add(key);
      for (const id of ids) perRule.set(id, (perRule.get(id) ?? 0) + 1);
      candidates.push({
        label: `C${candidates.length + 1}`, rules: ids, title: flat(made.title), type: made.type,
        preconditions: made.preconditions.map(flat).filter(Boolean), steps: made.steps.map(flat), expected: flat(made.expected),
      });
    }
  }
  if (candidates.length === 0) return result;
  const brief = new Map(candidates.map((c) => [c.label, { id: c.label, rules: c.rules, title: c.title, type: c.type, steps: c.steps, expected: c.expected }]));

  // 2. A second look, by the check model, against the rule's own wording.
  const checked = await service.call({
    purpose: 'case-check',
    model: 'check',
    system: CASE_CHECK_SYSTEM,
    prompt: checkPrompt(candidates.map((c) => ({ label: c.label, rules: c.rules.map(toCaseRule), summary: brief.get(c.label)! }))),
    schema: checkReply,
    maxOutputTokens: CHECK_TOKENS,
  });
  result.calls++;
  result.costUsd += checked.costUsd;
  const verdicts = new Map(understood(checkReply, checked.object, 'the check of the cases').checks.map((c) => [c.id, c]));
  const kept = candidates.filter((c) => {
    const verdict = verdicts.get(c.label);
    // A case the check did not mention has not been checked, so it is not kept.
    const why = !verdict ? 'the second check did not judge it'
      : !verdict.matchesRule ? `it does not test its rule: ${flat(verdict.reason)}`
      : !verdict.concrete ? `it has no concrete data: ${flat(verdict.reason)}`
      : !verdict.observable ? `its expected result cannot be observed: ${flat(verdict.reason)}`
      : undefined;
    if (why) drop(c.title, why);
    return !why;
  });
  if (kept.length === 0) return result;

  // 3. Repeats of cases already written, or of each other. Only when there is something to compare.
  const related = near(kept.flatMap((c) => c.rules));
  const repeated = new Set<string>();
  if (related.length > 0 || kept.some((c) => kept.some((d) => d !== c && d.rules.some((id) => c.rules.includes(id))))) {
    const reply = await service.call({
      purpose: 'duplicates',
      system: DUPLICATES_SYSTEM,
      prompt: duplicatesPrompt(kept.map((c) => brief.get(c.label)!), related.map(summary)),
      schema: duplicatesReply,
      maxOutputTokens: DUPLICATE_TOKENS,
    });
    result.calls++;
    result.costUsd += reply.costUsd;
    const order = kept.map((c) => c.label);
    const existing = new Set(related.map((item) => item.id));
    for (const { id, of } of understood(duplicatesReply, reply.object, 'the repeated cases').duplicates) {
      // Only a repeat of something that stays: a case already written, or an earlier new one.
      if (order.includes(id) && (existing.has(of) || (order.includes(of) && order.indexOf(of) < order.indexOf(id)))) {
        repeated.add(id);
        drop(kept[order.indexOf(id)]!.title, `it repeats ${existing.has(of) ? of : `the case "${kept[order.indexOf(of)]!.title}"`}`);
      }
    }
  }
  const final = kept.filter((c) => !repeated.has(c.label));
  if (final.length === 0) return result;

  // 4. Write, to the file of the first rule each case names. Evidry never changes a case already there.
  const ids = nextIds('CASE', final.length, [...rules.keys(), ...allCases.map(({ item }) => item.id)], loadAllState(repository).highest.CASE ?? 0);
  const byFeature = new Map<string, { id: string; made: (typeof final)[number] }[]>();
  for (const [i, made] of final.entries()) {
    const feature = rules.get(made.rules[0]!)!.feature;
    byFeature.set(feature, [...(byFeature.get(feature) ?? []), { id: ids[i]!, made }]);
  }
  for (const [feature, items] of byFeature) {
    const written = updateCases(repository, feature, (file) => {
      for (const { id, made } of items) {
        file = addCase(file, {
          id, title: made.title, rules: made.rules, type: made.type, preconditions: made.preconditions, steps: made.steps,
          expected: made.expected,
          dependsOn: made.rules.filter((rule) => rules.get(rule)!.rule.status === 'proposed'),
        });
      }
      return file;
    });
    updateState(repository, feature, (state) => {
      for (const { id, made } of items) {
        const item = written.cases.find((c) => c.id === id)!;
        state = recordCase(state, id, textOf(written, item), Object.fromEntries(made.rules.map((rule) => [rule, wordings[rule]!])));
      }
      return state;
    });
    for (const { id, made } of items) result.added.push({ id, title: made.title, rules: made.rules, feature });
  }
  result.added.sort((a, b) => Number(a.id.slice(5)) - Number(b.id.slice(5)));
  return result;
}

