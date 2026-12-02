// Rules files, evidry/rules/<feature>.md (spec section 5). People edit them by hand, so reading
// keeps every line, and each change below touches only the lines it names.
import { isId } from './ids.js';
import {
  type Doc,
  conflictMarkers,
  copyDoc,
  endOfContent,
  insertLines,
  parseDoc,
  printDoc,
  replaceLine,
  sections,
} from './markdown.js';

export const RULE_STATUSES = ['proposed', 'approved', 'retired'] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

export interface Checked {
  name: string;
  date: string;
}

export interface Rule {
  id: string;
  title: string;
  status: RuleStatus;
  /** Where in a requirement it came from, as written. */
  source?: string;
  /** People who checked it by hand. Whether the marks still hold is for the state to say. */
  checked: Checked[];
  /** Rules this one contradicts. */
  conflicts: string[];
  /** The rule's wording: the text under its heading, without the proposed change. */
  wording: string;
  /** A change to the wording that no person has accepted yet; the old wording stays in force. */
  proposedChange?: string;
  /** Lines of the rule in the file, from 0: the heading, and one past its last line. */
  start: number;
  end: number;
}

export interface RulesFile {
  doc: Doc;
  rules: Rule[];
  openQuestions: string[];
  /** Why Evidry must stop and ask the user. */
  problems: string[];
  /** Things worth saying that do not stop anything. */
  warnings: string[];
}

const HEADING = /^##[ \t]+([A-Z][A-Z0-9]*-\d+)[ \t]*:[ \t]*(.*?)[ \t]*$/;
const OPEN_QUESTIONS = /^##[ \t]+Open questions[ \t]*$/i;
const FIELD = /^(Status|Source|Checked|Conflicts)[ \t]*:[ \t]*(.*?)[ \t]*$/i;
const PROPOSED = /^>[ \t]*\*\*Proposed change\*\*[ \t]*$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const noBom = (line: string) => line.replace(/^\uFEFF/, '');

export function parseRules(text: string): RulesFile {
  const doc = parseDoc(text);
  const rules: Rule[] = [];
  const openQuestions: string[] = [];
  const problems: string[] = [];
  const warnings: string[] = [];

  for (const line of conflictMarkers(doc)) {
    problems.push(`line ${line + 1}: a merge left conflict markers in the file`);
  }

  for (const section of sections(doc)) {
    const heading = noBom(doc.lines[section.start]!);
    if (OPEN_QUESTIONS.test(heading)) {
      for (const line of doc.lines.slice(section.start + 1, section.end)) {
        const bullet = /^\s*[-*][ \t]+(.*\S)\s*$/.exec(line);
        if (bullet) openQuestions.push(bullet[1]!);
      }
      continue;
    }
    const match = HEADING.exec(heading);
    if (!match) continue; // another section: kept, not understood
    const [, id, title] = match as unknown as [string, string, string];
    const rule: Rule = {
      id, title, status: 'proposed', checked: [], conflicts: [], wording: '',
      start: section.start, end: section.end,
    };

    // The fields come straight under the heading, maybe after a blank line.
    let at = section.start + 1;
    while (at < section.end && doc.lines[at]!.trim() === '' && FIELD.test(doc.lines[at + 1] ?? '')) at++;
    let statusSeen = false;
    for (; at < section.end; at++) {
      const field = FIELD.exec(doc.lines[at]!);
      if (!field) break;
      const [, key, value] = field as unknown as [string, string, string];
      switch (key.toLowerCase()) {
        case 'status': {
          const status = value.toLowerCase();
          if (statusSeen) problems.push(`${id}: there are two Status lines`);
          else if ((RULE_STATUSES as readonly string[]).includes(status)) rule.status = status as RuleStatus;
          else problems.push(`${id}: "${value}" is not a status; use proposed, approved or retired`);
          statusSeen = true;
          break;
        }
        case 'source':
          rule.source = value;
          break;
        case 'checked': {
          const comma = value.lastIndexOf(',');
          const name = value.slice(0, comma).trim();
          const date = value.slice(comma + 1).trim();
          if (comma > 0 && name && DATE.test(date)) rule.checked.push({ name, date });
          else warnings.push(`${id}: "Checked: ${value}" is not "name, YYYY-MM-DD", so it is ignored`);
          break;
        }
        default: // conflicts
          for (const other of value.split(/[,\s]+/).filter(Boolean)) {
            if (isId(other)) rule.conflicts.push(other);
            else warnings.push(`${id}: "${other}" in Conflicts is not a rule ID`);
          }
      }
    }
    if (!statusSeen) warnings.push(`${id}: there is no Status line, so it counts as proposed`);

    // The wording, apart from a proposed change block.
    const wording: string[] = [];
    for (let line = at; line < section.end; line++) {
      if (PROPOSED.test(doc.lines[line]!)) {
        const block: string[] = [];
        for (line++; line < section.end && doc.lines[line]!.startsWith('>'); line++) {
          block.push(doc.lines[line]!.replace(/^>[ \t]?/, ''));
        }
        line--;
        rule.proposedChange = block.join('\n').trim();
      } else {
        wording.push(doc.lines[line]!);
      }
    }
    rule.wording = wording.join('\n').trim();
    if (!rule.wording) warnings.push(`${id}: the rule has no wording`);
    rules.push(rule);
  }

  const seen = new Map<string, Rule>();
  for (const rule of rules) {
    const first = seen.get(rule.id);
    if (first) problems.push(`${rule.id} is used twice: lines ${first.start + 1} and ${rule.start + 1}`);
    else seen.set(rule.id, rule);
  }
  return { doc, rules, openQuestions, problems, warnings };
}

export const printRules = (file: RulesFile) => printDoc(file.doc);

export function findRule(file: RulesFile, id: string): Rule | undefined {
  return file.rules.find((rule) => rule.id === id);
}

/** Rules that people have accepted. Only these can be grounds for a suspected bug. */
export const approvedRules = (file: RulesFile) => file.rules.filter((rule) => rule.status === 'approved');

function need(file: RulesFile, id: string): Rule {
  const rule = findRule(file, id);
  if (!rule) throw new Error(`There is no rule ${id}.`);
  return rule;
}

/** Text that would split a section or pass for a heading must not be written into one. */
function single(text: string, what: string): string {
  const flat = text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  if (!flat) throw new Error(`${what} is empty.`);
  return flat;
}

function safe(text: string, what: string): string[] {
  const lines = text.trim().split(/\r\n|\n/);
  if (!text.trim()) throw new Error(`${what} is empty.`);
  const bad = lines.find((line) => /^##(?!#)\s/.test(line) || /^(<{7}|={7}|>{7})(\s|$)/.test(line));
  if (bad !== undefined) throw new Error(`${what} has a line that would break the file: ${bad}`);
  return lines;
}

const reparse = (file: RulesFile) => parseRules(printRules(file));

/** Every change works on a copy, so the file it was given still describes what it did. */
const fresh = (file: RulesFile): RulesFile => ({ ...file, doc: copyDoc(file.doc) });

/** The line after a rule's last field (or its heading, when it has none). */
function afterFields(file: RulesFile, rule: Rule): number {
  let at = rule.start + 1;
  let last = rule.start;
  while (at < rule.end) {
    if (FIELD.test(file.doc.lines[at]!)) last = at;
    else if (file.doc.lines[at]!.trim() !== '' || !FIELD.test(file.doc.lines[at + 1] ?? '')) break;
    at++;
  }
  return last + 1;
}

export function setStatus(file: RulesFile, id: string, status: RuleStatus): RulesFile {
  file = fresh(file);
  const rule = need(file, id);
  const lines = file.doc.lines;
  for (let at = rule.start + 1; at < rule.end; at++) {
    const match = /^(Status[ \t]*:[ \t]*)/i.exec(lines[at]!);
    if (match) {
      replaceLine(file.doc, at, `${match[1]}${status}`);
      return reparse(file);
    }
  }
  insertLines(file.doc, rule.start + 1, [`Status: ${status}`]);
  return reparse(file);
}

export function addChecked(file: RulesFile, id: string, { name, date }: Checked): RulesFile {
  file = fresh(file);
  const rule = need(file, id);
  if (!DATE.test(date)) throw new Error(`${date} is not a date like 2026-12-03.`);
  insertLines(file.doc, afterFields(file, rule), [`Checked: ${single(name, 'The name')}, ${date}`]);
  return reparse(file);
}

/** Replaces the rule's Conflicts line, or adds one; an empty list removes it. */
export function setConflicts(file: RulesFile, id: string, others: string[]): RulesFile {
  file = fresh(file);
  const rule = need(file, id);
  for (const other of others) if (!isId(other)) throw new Error(`${other} is not a rule ID.`);
  const at = file.doc.lines.findIndex((line, i) => i > rule.start && i < rule.end && /^Conflicts[ \t]*:/i.test(line));
  const text = `Conflicts: ${others.join(', ')}`;
  if (at >= 0 && others.length === 0) {
    file.doc.lines.splice(at, 1);
    file.doc.ends.splice(at, 1);
  } else if (at >= 0) {
    replaceLine(file.doc, at, text);
  } else if (others.length > 0) {
    insertLines(file.doc, afterFields(file, rule), [text]);
  }
  return reparse(file);
}

/** Adds a block under the rule. The old wording stays in force; a person decides. */
export function addProposedChange(file: RulesFile, id: string, text: string): RulesFile {
  file = fresh(file);
  const rule = need(file, id);
  if (rule.proposedChange !== undefined) throw new Error(`${id} already has a proposed change.`);
  const block = ['> **Proposed change**', ...safe(text, 'The proposed change').map((line) => `> ${line}`.trimEnd())];
  const at = endOfContent(file.doc, { start: rule.start, end: rule.end });
  insertLines(file.doc, at, ['', ...block]);
  return reparse(file);
}

export function addOpenQuestion(file: RulesFile, text: string): RulesFile {
  const question = single(text, 'The question');
  if (file.openQuestions.includes(question)) return file;
  file = fresh(file);
  const section = sections(file.doc).find((s) => OPEN_QUESTIONS.test(noBom(file.doc.lines[s.start]!)));
  if (section) {
    insertLines(file.doc, endOfContent(file.doc, section), [`- ${question}`]);
  } else {
    const end = endOfContent(file.doc, { start: 0, end: file.doc.lines.length });
    insertLines(file.doc, end, ['', '## Open questions', '', `- ${question}`]);
  }
  return reparse(file);
}

export interface NewRule {
  id: string;
  title: string;
  wording: string;
  status?: RuleStatus;
  source?: string;
  conflicts?: string[];
}

/** A new rule, before the open questions if there are any, else at the end. */
export function addRule(file: RulesFile, rule: NewRule): RulesFile {
  file = fresh(file);
  if (!isId(rule.id)) throw new Error(`${rule.id} is not a rule ID.`);
  if (findRule(file, rule.id)) throw new Error(`${rule.id} is already used.`);
  const section = [
    `## ${rule.id}: ${single(rule.title, 'The title')}`,
    `Status: ${rule.status ?? 'proposed'}`,
    ...(rule.source ? [`Source: ${single(rule.source, 'The source')}`] : []),
    ...(rule.conflicts?.length ? [`Conflicts: ${rule.conflicts.join(', ')}`] : []),
    '',
    ...safe(rule.wording, 'The wording'),
  ];
  const doc = file.doc;
  const questions = sections(doc).find((s) => OPEN_QUESTIONS.test(noBom(doc.lines[s.start]!)));
  if (questions) {
    insertLines(doc, questions.start, [...section, '']);
  } else {
    const last = doc.lines.length - (doc.lines[doc.lines.length - 1] === '' && doc.ends[doc.ends.length - 1] === '' ? 1 : 0);
    const end = endOfContent(doc, { start: 0, end: last });
    insertLines(doc, end, end === 0 ? section : ['', ...section]);
  }
  return reparse(file);
}

/** A new, empty rules file. */
export function newRulesFile(feature: string): RulesFile {
  return parseRules(`# ${single(feature, 'The feature')} rules\n`);
}
