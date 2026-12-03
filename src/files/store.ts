// Reading and writing rules and cases files without losing what a person wrote (spec section 4).
//
// Every change reads the file again just before it writes, so an edit made while Evidry was busy
// with a model is kept, and the file is replaced in one step, so it is never left half written.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { type CasesFile, newCasesFile, parseCases, printCases } from './cases.js';
import { featurePath, type Kind, listFeatures } from './layout.js';
import { newRulesFile, parseRules, printRules, type RulesFile } from './rules.js';

/** A file Evidry must not go on with until the user has looked at it. It never resolves these. */
export class FileProblem extends Error {
  override name = 'FileProblem';
  constructor(
    readonly file: string,
    readonly problems: string[],
  ) {
    super(`${file} needs your attention:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  }
}

export function writeAtomically(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, text);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function load<T extends { problems: string[] }>(path: string, parse: (text: string) => T, empty: () => T): T {
  const file = existsSync(path) ? parse(readFileSync(path, 'utf8')) : empty();
  if (file.problems.length > 0) throw new FileProblem(path, file.problems);
  return file;
}

export function loadRules(repository: string, feature: string): RulesFile {
  return load(featurePath(repository, 'rules', feature), parseRules, () => newRulesFile(feature));
}

export function loadCases(repository: string, feature: string): CasesFile {
  return load(featurePath(repository, 'cases', feature), parseCases, () => newCasesFile(feature));
}

/** Changes a rules file: reads it now, applies the change, writes only if something changed. */
export function updateRules(repository: string, feature: string, change: (file: RulesFile) => RulesFile): RulesFile {
  const path = featurePath(repository, 'rules', feature);
  const before = loadRules(repository, feature);
  const after = change(before);
  if (printRules(after) !== printRules(before) || !existsSync(path)) writeAtomically(path, printRules(after));
  return after;
}

export function updateCases(repository: string, feature: string, change: (file: CasesFile) => CasesFile): CasesFile {
  const path = featurePath(repository, 'cases', feature);
  const before = loadCases(repository, feature);
  const after = change(before);
  if (printCases(after) !== printCases(before) || !existsSync(path)) writeAtomically(path, printCases(after));
  return after;
}

export interface Repository {
  rules: Record<string, RulesFile>;
  cases: Record<string, CasesFile>;
}

/** Every rules and cases file. An ID used in two files stops Evidry, as one in a file does. */
export function loadAll(repository: string): Repository {
  const rules: Record<string, RulesFile> = {};
  const cases: Record<string, CasesFile> = {};
  const owner = new Map<string, string>();
  const problems: string[] = [];

  for (const feature of listFeatures(repository, 'rules')) {
    rules[feature] = loadRules(repository, feature);
    for (const { id } of rules[feature]!.rules) {
      const first = owner.get(id);
      if (first) problems.push(`${id} is in both rules/${first}.md and rules/${feature}.md`);
      owner.set(id, feature);
    }
  }
  owner.clear();
  for (const feature of listFeatures(repository, 'cases')) {
    cases[feature] = loadCases(repository, feature);
    for (const { id } of cases[feature]!.cases) {
      const first = owner.get(id);
      if (first) problems.push(`${id} is in both cases/${first}.md and cases/${feature}.md`);
      owner.set(id, feature);
    }
  }
  if (problems.length > 0) throw new FileProblem('evidry/', problems);
  return { rules, cases };
}

export type { Kind };
