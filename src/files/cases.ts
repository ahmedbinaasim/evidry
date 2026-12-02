// QA case files, evidry/cases/<feature>.md (spec section 6). People edit them by hand and an
// approved or edited case is never rewritten, so a case is only ever added, or has its status
// line changed. Everything else in the file stays exactly as it was.
import { isId } from './ids.js';
import { conflictMarkers, copyDoc, endOfContent, insertLines, parseDoc, printDoc, replaceLine, sections, type Doc } from './markdown.js';

export const CASE_STATUSES = ['proposed', 'approved', 'retired'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CASE_TYPES = ['normal', 'boundary', 'invalid input'] as const;
export type CaseType = (typeof CASE_TYPES)[number];

export interface QaCase {
  id: string;
  title: string;
  /** The rules the case tests. */
  rules: string[];
  status: CaseStatus;
  type?: CaseType;
  /** Unapproved rules the case depends on, written when the case was made. */
  dependsOn: string[];
  preconditions: string[];
  steps: string[];
  expected: string;
  start: number;
  end: number;
}

export interface CasesFile {
  doc: Doc;
  cases: QaCase[];
  problems: string[];
  warnings: string[];
}

const HEADING = /^##[ \t]+(CASE-\d+)[ \t]*:[ \t]*(.*?)[ \t]*$/;
const FIELD = /^(Rules|Status|Type|Depends on)[ \t]*:[ \t]*(.*?)[ \t]*$/i;
const LABEL = /^(Preconditions|Steps|Expected)[ \t]*:[ \t]*(.*?)[ \t]*$/i;

const noBom = (line: string) => line.replace(/^\uFEFF/, '');
const ids = (value: string) => value.split(/[,\s]+/).filter(Boolean);

export function parseCases(text: string): CasesFile {
  const doc = parseDoc(text);
  const cases: QaCase[] = [];
  const problems: string[] = [];
  const warnings: string[] = [];

  for (const line of conflictMarkers(doc)) {
    problems.push(`line ${line + 1}: a merge left conflict markers in the file`);
  }

  for (const section of sections(doc)) {
    const match = HEADING.exec(noBom(doc.lines[section.start]!));
    if (!match) continue;
    const [, id, title] = match as unknown as [string, string, string];
    const found: QaCase = {
      id, title, rules: [], status: 'proposed', dependsOn: [], preconditions: [], steps: [], expected: '',
      start: section.start, end: section.end,
    };

    let statusSeen = false;
    let label: 'preconditions' | 'steps' | 'expected' | undefined;
    const expected: string[] = [];
    for (let at = section.start + 1; at < section.end; at++) {
      const line = doc.lines[at]!;
      const field = label === undefined ? FIELD.exec(line) : null;
      const heading = LABEL.exec(line);
      if (field) {
        const [, key, value] = field as unknown as [string, string, string];
        if (key.toLowerCase() === 'rules') {
          for (const rule of ids(value)) {
            if (isId(rule)) found.rules.push(rule);
            else warnings.push(`${id}: "${rule}" in Rules is not a rule ID`);
          }
        } else if (key.toLowerCase() === 'status') {
          const status = value.toLowerCase();
          if (statusSeen) problems.push(`${id}: there are two Status lines`);
          else if ((CASE_STATUSES as readonly string[]).includes(status)) found.status = status as CaseStatus;
          else problems.push(`${id}: "${value}" is not a status; use proposed, approved or retired`);
          statusSeen = true;
        } else if (key.toLowerCase() === 'type') {
          if ((CASE_TYPES as readonly string[]).includes(value.toLowerCase())) found.type = value.toLowerCase() as CaseType;
          else warnings.push(`${id}: "${value}" is not a case type; use normal, boundary or invalid input`);
        } else {
          found.dependsOn.push(...ids(value).filter(isId));
        }
      } else if (heading) {
        label = heading[1]!.toLowerCase() as typeof label;
        if (label === 'expected' && heading[2]) expected.push(heading[2]);
      } else if (label === 'preconditions') {
        const bullet = /^\s*[-*][ \t]+(.*\S)\s*$/.exec(line);
        if (bullet) found.preconditions.push(bullet[1]!);
      } else if (label === 'steps') {
        const step = /^\s*\d+[.)][ \t]+(.*\S)\s*$/.exec(line);
        if (step) found.steps.push(step[1]!);
      } else if (label === 'expected') {
        expected.push(line);
      }
    }
    found.expected = expected.join('\n').trim();
    if (!statusSeen) warnings.push(`${id}: there is no Status line, so it counts as proposed`);
    if (found.rules.length === 0) warnings.push(`${id}: the case names no rule`);
    if (found.steps.length === 0) warnings.push(`${id}: the case has no steps`);
    if (!found.expected) warnings.push(`${id}: the case has no expected result`);
    cases.push(found);
  }

  const seen = new Map<string, QaCase>();
  for (const found of cases) {
    const first = seen.get(found.id);
    if (first) problems.push(`${found.id} is used twice: lines ${first.start + 1} and ${found.start + 1}`);
    else seen.set(found.id, found);
  }
  return { doc, cases, problems, warnings };
}

export const printCases = (file: CasesFile) => printDoc(file.doc);

/** Every change works on a copy, so the file it was given still describes what it did. */
const fresh = (file: CasesFile): CasesFile => ({ ...file, doc: copyDoc(file.doc) });

export const findCase = (file: CasesFile, id: string) => file.cases.find((c) => c.id === id);

/** Text that would split a section or pass for a heading must not be written into one. */
function line(text: string, what: string): string {
  const flat = text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  if (!flat) throw new Error(`${what} is empty.`);
  if (/^(##(?!#)\s|<{7}|={7}|>{7})/.test(flat)) throw new Error(`${what} would break the file: ${flat}`);
  return flat;
}

export interface NewCase {
  id: string;
  title: string;
  rules: string[];
  type: CaseType;
  preconditions: string[];
  steps: string[];
  expected: string;
  /** Unapproved rules the case rests on. */
  dependsOn?: string[];
}

/** Adds a case after the others, as proposed. Nothing that is already there is changed. */
export function addCase(file: CasesFile, created: NewCase): CasesFile {
  file = fresh(file);
  if (!/^CASE-\d+$/.test(created.id)) throw new Error(`${created.id} is not a case ID.`);
  if (findCase(file, created.id)) throw new Error(`${created.id} is already used.`);
  for (const rule of created.rules) if (!isId(rule)) throw new Error(`${rule} is not a rule ID.`);
  if (created.rules.length === 0) throw new Error('A case must name a rule.');
  if (created.steps.length === 0) throw new Error('A case must have steps.');

  const section = [
    `## ${created.id}: ${line(created.title, 'The title')}`,
    `Rules: ${created.rules.join(', ')}`,
    'Status: proposed',
    `Type: ${created.type}`,
    ...(created.dependsOn?.length ? [`Depends on: ${created.dependsOn.join(', ')}`] : []),
    '',
    ...(created.preconditions.length
      ? ['Preconditions:', ...created.preconditions.map((item) => `- ${line(item, 'A precondition')}`), '']
      : []),
    'Steps:',
    ...created.steps.map((step, i) => `${i + 1}. ${line(step, 'A step')}`),
    '',
    `Expected: ${line(created.expected, 'The expected result')}`,
  ];
  const doc = file.doc;
  const end = endOfContent(doc, { start: 0, end: doc.lines.length });
  insertLines(doc, end, end === 0 ? section : ['', ...section]);
  return parseCases(printCases(file));
}

/** Changes the Status line of one case, as a person would, or adds one. */
export function setCaseStatus(file: CasesFile, id: string, status: CaseStatus): CasesFile {
  file = fresh(file);
  const found = findCase(file, id);
  if (!found) throw new Error(`There is no case ${id}.`);
  for (let at = found.start + 1; at < found.end; at++) {
    const match = /^(Status[ \t]*:[ \t]*)/i.exec(file.doc.lines[at]!);
    if (match) {
      replaceLine(file.doc, at, `${match[1]}${status}`);
      return parseCases(printCases(file));
    }
  }
  insertLines(file.doc, found.start + 1, [`Status: ${status}`]);
  return parseCases(printCases(file));
}

export function newCasesFile(feature: string): CasesFile {
  return parseCases(`# ${line(feature, 'The feature')} cases\n`);
}
