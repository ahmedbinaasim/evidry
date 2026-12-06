// `qa`, first half: rules, open questions, conflicts and proposed changes, from requirement files
// (spec sections 5 and 6). The model reads the documents; the core decides what is kept, writes
// only to Evidry's own files, and never changes a rule's wording or its status.
import { basename, extname } from 'node:path';
import { checkFeature, loadAll, nextIds, type Repository, updateRules } from '../files/index.js';
import { addOpenQuestion, addProposedChange, addRule, findRule, setConflicts, type RulesFile } from '../files/rules.js';
import { selectFiles, type ModelService, ModelConfigError } from '../model/index.js';
import type { Settings } from '../settings.js';
import { fingerprint, loadAllState, recordIds, updateState } from '../state/index.js';
import { conflictsPrompt, CONFLICTS_SYSTEM, type KnownRule, rulesPrompt, RULES_SYSTEM } from './prompts.js';
import { conflictsReply, extraction } from './schema.js';

export interface DroppedItem {
  file: string;
  what: string;
  reason: string;
}

export interface FileOutcome {
  /** The requirement file. */
  source: string;
  feature: string;
  prefix: string;
  added: { id: string; title: string }[];
  /** Rules that got a "Proposed change" block. */
  proposedChanges: string[];
  questions: string[];
  /** Statements that were already written down. */
  unchanged: number;
}

export interface RulesResult {
  files: FileOutcome[];
  conflicts: { a: string; b: string; reason: string }[];
  dropped: DroppedItem[];
  costUsd: number;
  calls: number;
}

export interface ProposeOptions {
  repository: string;
  settings: Settings;
  service: ModelService;
  /** Requirement files, relative to the repository. */
  files: string[];
  env?: Record<string, string | undefined>;
}

/** Text that would pass for a heading or a merge marker once written into a rules file. */
const BREAKS_FILE = /^(##(?!#)|<{7}|={7}|>{7})/;
const RULE_TOKENS = 8000;
const CONFLICT_TOKENS = 3000;
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const lowered = (text: string) => flat(text).toLowerCase();

/** The requirement files that may be sent, or a message saying why one cannot. */
export function readRequirements(options: Pick<ProposeOptions, 'repository' | 'settings' | 'files' | 'env'>) {
  if (options.files.length === 0) throw new Error('Name at least one requirements file, such as: evidry qa docs/checkout.md');
  const { send, leftOut } = selectFiles(options.repository, options.files, options.settings, options.env);
  if (leftOut.length > 0) {
    throw new Error(`These files cannot be used:\n${leftOut.map((l) => `  ${l.path} ${l.reason}`).join('\n')}`);
  }
  return send;
}

/** Where in the document a quote stands: the heading above it, else the line. */
export function locate(text: string, quote: string): string | undefined {
  const wanted = lowered(quote);
  if (!wanted) return undefined;
  const lines = text.split(/\r\n|\n|\r/);
  // A quote may run over several lines. The smallest stretch of lines that holds it says where it is.
  for (let end = 0; end < lines.length; end++) {
    let joined = '';
    for (let start = end; start >= Math.max(0, end - 11); start--) {
      joined = lowered(`${lines[start]} ${joined}`);
      if (joined.includes(wanted)) {
        for (let at = start; at >= 0; at--) {
          const heading = /^#{1,6}[ \t]+(.+?)[ \t#]*$/.exec(lines[at]!);
          if (heading) return `"${heading[1]}"`;
        }
        return `line ${start + 1}`;
      }
    }
  }
  return undefined;
}

/** The reply in the shape that was asked for, or a message saying it was not. Nothing is written then. */
export function understood<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`The model's answer about ${what} was not in the shape asked for, so nothing was changed. Try again.`);
  return parsed.data;
}

const stem = (path: string) => basename(path, extname(path)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The feature a document belongs to: the one whose rules already come from it, else the suggestion. */
function featureFor(path: string, suggested: string, repo: Repository): string {
  for (const [feature, file] of Object.entries(repo.rules)) {
    if (file.rules.some((rule) => rule.source?.split(',')[0]?.trim() === path)) return feature;
  }
  for (const name of [suggested.trim().toLowerCase(), stem(path)]) {
    try {
      return checkFeature(name);
    } catch {
      // Try the next name.
    }
  }
  throw new Error(`No feature name can be made for ${path}. Name the file with letters and digits.`);
}

/** The prefix a feature already uses, else the suggested one, else made from the name. */
function prefixFor(feature: string, suggested: string, repo: Repository): string {
  const counts = new Map<string, number>();
  for (const rule of repo.rules[feature]?.rules ?? []) {
    const prefix = /^([A-Z][A-Z0-9]*)-\d+$/.exec(rule.id)?.[1];
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  const used = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (used) return used;
  const clean = suggested.trim().toUpperCase();
  if (/^[A-Z][A-Z0-9]{1,5}$/.test(clean)) return clean;
  return feature.replace(/[^a-z]/g, '').slice(0, 3).toUpperCase().padEnd(3, 'X');
}

const known = (repo: Repository): KnownRule[] =>
  Object.values(repo.rules).flatMap((file) => file.rules.map((r) => ({ id: r.id, status: r.status, wording: r.wording })));

const allIds = (repo: Repository) => [
  ...Object.values(repo.rules).flatMap((f) => f.rules.map((r) => r.id)),
  ...Object.values(repo.cases).flatMap((f) => f.cases.map((c) => c.id)),
];

function ruleFile(repo: Repository, id: string): { feature: string; file: RulesFile } | undefined {
  for (const [feature, file] of Object.entries(repo.rules)) {
    if (findRule(file, id)) return { feature, file };
  }
  return undefined;
}

export async function proposeRules(options: ProposeOptions): Promise<RulesResult> {
  const { repository, service } = options;
  if (!options.settings.model) throw new ModelConfigError('No model is set. Add "model" to evidry.yaml.');
  const documents = readRequirements(options);
  const result: RulesResult = { files: [], conflicts: [], dropped: [], costUsd: 0, calls: 0 };
  const added: string[] = [];

  for (const document of documents) {
    const repo = loadAll(repository);
    const reply = await service.call({
      purpose: 'rules',
      system: RULES_SYSTEM,
      prompt: rulesPrompt(document.path, document.text, known(repo)),
      schema: extraction,
      maxOutputTokens: RULE_TOKENS,
    });
    result.calls++;
    result.costUsd += reply.costUsd;
    const found = understood(extraction, reply.object, 'the rules');

    const feature = featureFor(document.path, found.feature, repo);
    const prefix = prefixFor(feature, found.prefix, repo);
    const outcome: FileOutcome = { source: document.path, feature, prefix, added: [], proposedChanges: [], questions: [], unchanged: 0 };
    const drop = (what: string, why: string) => result.dropped.push({ file: document.path, what: flat(what).slice(0, 120), reason: why });

    // Decide what to do with each statement before anything is written.
    const fresh: { title: string; wording: string; source: string }[] = [];
    const changes: { id: string; text: string }[] = [];
    const wordings = new Set(known(repo).map((rule) => fingerprint(rule.wording)));
    for (const item of found.rules) {
      const wording = flat(item.wording);
      const where = locate(document.text, item.quote);
      if (!wording || !flat(item.title)) {
        drop(item.title || item.wording, 'it has no title or no wording');
      } else if (where === undefined) {
        drop(wording, 'its quote is not in the document, so the rule may not come from it');
      } else if (BREAKS_FILE.test(wording) || BREAKS_FILE.test(flat(item.title))) {
        drop(wording, 'it starts like a heading or a merge marker, which would break the rules file');
      } else if (wording.length > 1000 || flat(item.title).length > 160) {
        drop(wording, 'it is too long for one rule; it should be split');
      } else if (item.existing !== null && ruleFile(repo, item.existing)) {
        const existing = findRule(ruleFile(repo, item.existing)!.file, item.existing)!;
        if (!item.changed || fingerprint(existing.wording) === fingerprint(wording)) outcome.unchanged++;
        else if (existing.status === 'retired') drop(wording, `${existing.id} is retired`);
        else if (existing.proposedChange !== undefined && fingerprint(existing.proposedChange) === fingerprint(wording)) outcome.unchanged++;
        else if (existing.proposedChange !== undefined) drop(wording, `${existing.id} already has a proposed change waiting for a decision`);
        else changes.push({ id: existing.id, text: wording });
      } else if (wordings.has(fingerprint(wording))) {
        outcome.unchanged++;
      } else {
        wordings.add(fingerprint(wording));
        fresh.push({ title: flat(item.title), wording, source: `${document.path}, ${where}` });
      }
    }

    const ids = nextIds(prefix, fresh.length, allIds(repo), loadAllState(repository).highest[prefix] ?? 0);
    const questions = found.questions.filter((q) => {
      const ok = flat(q.text) !== '' && locate(document.text, q.quote) !== undefined;
      if (!ok) drop(q.text, 'its quote is not in the document');
      return ok;
    });

    // Written in one change, to the file as it is now.
    updateRules(repository, feature, (file) => {
      for (const [i, rule] of fresh.entries()) {
        file = addRule(file, { id: ids[i]!, title: rule.title, wording: rule.wording, source: rule.source });
        outcome.added.push({ id: ids[i]!, title: rule.title });
      }
      for (const q of questions) {
        const before = file.openQuestions.length;
        file = addOpenQuestion(file, q.text);
        if (file.openQuestions.length > before) outcome.questions.push(flat(q.text));
      }
      return file;
    });
    for (const change of changes) {
      const place = ruleFile(loadAll(repository), change.id)!;
      updateRules(repository, place.feature, (file) => addProposedChange(file, change.id, change.text));
      outcome.proposedChanges.push(change.id);
    }
    if (ids.length > 0) updateState(repository, feature, (state) => recordIds(state, ids));
    added.push(...ids);
    result.files.push(outcome);
  }

  if (added.length > 0) await findConflicts(options, added, result);
  return result;
}

/** Asks which of the rules contradict each other, and writes a Conflicts line on both sides. */
async function findConflicts(options: ProposeOptions, added: string[], result: RulesResult): Promise<void> {
  const { repository, service } = options;
  const repo = loadAll(repository);
  const rules = known(repo).filter((rule) => rule.status !== 'retired');
  if (rules.length < 2) return;
  const reply = await service.call({
    purpose: 'conflicts',
    system: CONFLICTS_SYSTEM,
    prompt: conflictsPrompt(rules, added),
    schema: conflictsReply,
    maxOutputTokens: CONFLICT_TOKENS,
  });
  result.calls++;
  result.costUsd += reply.costUsd;

  const live = new Set(rules.map((rule) => rule.id));
  const pairs = new Map<string, Set<string>>();
  for (const { a, b, reason } of understood(conflictsReply, reply.object, 'the conflicts').conflicts) {
    if (a === b || !live.has(a) || !live.has(b)) continue;
    if (!added.includes(a) && !added.includes(b)) continue;
    const key = [a, b].sort().join(' ');
    if (result.conflicts.some((c) => [c.a, c.b].sort().join(' ') === key)) continue;
    result.conflicts.push({ a, b, reason: flat(reason) });
    (pairs.get(a) ?? pairs.set(a, new Set()).get(a)!).add(b);
    (pairs.get(b) ?? pairs.set(b, new Set()).get(b)!).add(a);
  }
  for (const [id, others] of pairs) {
    const place = ruleFile(loadAll(repository), id)!;
    updateRules(repository, place.feature, (file) => {
      const current = findRule(file, id)!.conflicts;
      return setConflicts(file, id, [...new Set([...current, ...others])].sort(byNumber));
    });
  }
}

const byNumber = (a: string, b: string) => {
  const [pa, na] = a.split('-');
  const [pb, nb] = b.split('-');
  return pa === pb ? Number(na) - Number(nb) : pa! < pb! ? -1 : 1;
};

