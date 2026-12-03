// Reading and writing state files (spec section 9). Like the rules and cases files, a change reads
// the file again just before writing and replaces it in one step.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFeature, FOLDER } from '../files/layout.js';
import { FileProblem, writeAtomically } from '../files/store.js';
import { emptyState, parseState, printState, type State } from './file.js';
import { highestUsed } from './standing.js';

/** Tests that belong to no rule are kept in this one (C6). */
export const UNLINKED = '_unlinked';

const NAME = /^(?:[a-z0-9][a-z0-9-]{0,63}|_unlinked)$/;

export function statePath(repository: string, feature: string): string {
  if (feature !== UNLINKED) checkFeature(feature);
  return join(repository, FOLDER, 'state', `${feature}.json`);
}

export function listStates(repository: string): string[] {
  const folder = join(repository, FOLDER, 'state');
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith('.json') && NAME.test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort();
}

export function loadState(repository: string, feature: string): State {
  const path = statePath(repository, feature);
  if (!existsSync(path)) return emptyState();
  const { state, problems } = parseState(readFileSync(path, 'utf8'));
  if (problems.length > 0) throw new FileProblem(path, problems);
  return state;
}

/** Changes a state file: reads it now, applies the change, writes only if something changed. */
export function updateState(repository: string, feature: string, change: (state: State) => State): State {
  const path = statePath(repository, feature);
  const before = loadState(repository, feature);
  const after = change(before);
  if (printState(after) !== printState(before) || !existsSync(path)) writeAtomically(path, printState(after));
  return after;
}

export interface AllState {
  byFeature: Record<string, State>;
  /** The highest number used of each ID prefix, over every feature. */
  highest: Record<string, number>;
}

/** Every state file. A rule, case or test remembered in two of them stops Evidry, as a repeated ID does. */
export function loadAllState(repository: string): AllState {
  const byFeature: Record<string, State> = {};
  const problems: string[] = [];
  const seen = { rules: new Map<string, string>(), cases: new Map<string, string>(), tests: new Map<string, string>() };

  for (const feature of listStates(repository)) {
    const state = (byFeature[feature] = loadState(repository, feature));
    for (const kind of ['rules', 'cases', 'tests'] as const) {
      for (const id of Object.keys(state[kind])) {
        const first = seen[kind].get(id);
        if (first) problems.push(`${id} is remembered in both state/${first}.json and state/${feature}.json`);
        seen[kind].set(id, feature);
      }
    }
  }
  if (problems.length > 0) throw new FileProblem(join(FOLDER, 'state'), problems);
  return { byFeature, highest: highestUsed(Object.values(byFeature)) };
}
