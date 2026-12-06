// Failing tests (spec section 7, step 8): what is held, how it is written down, and how a
// scenario is told apart so that a rejected one is not written again.
import { join } from 'node:path';
import type { CommentPrefix } from '../files/markers.js';
import { FOLDER } from '../files/layout.js';
import { fingerprint } from '../state/index.js';
import { assemble, assertionLines, type Candidate } from './assemble.js';

export type FailureKind = 'suspected bug' | 'unexplained failure';

/** The rule, the function and what the test does, however it is worded or named. */
export const scenarioText = (c: Pick<Candidate, 'rules' | 'target' | 'code'>) =>
  `${[...c.rules].sort().join(',')}|${c.target}|${assertionLines(c.code).join('|')}`;

/** How a held scenario is remembered in the state. */
export const scenarioKey = (c: Pick<Candidate, 'rules' | 'target' | 'code'>) => fingerprint(scenarioText(c));

/** Where a held test is kept, and the folder that stands for it: moving the file out accepts it. */
export const heldFolder = (id: string) => join(FOLDER, 'held', id);

export function heldText(prefix: CommentPrefix, kind: FailureKind, reason: string, header: string, c: Candidate): string {
  const top = [
    `${prefix} Held by Evidry: ${kind}.`,
    `${prefix} ${reason.replace(/\s+/g, ' ').trim()}`,
    `${prefix} Evidry does not call this confirmed. To accept it, move this file into the test folder and remove the ending ".held".`,
    `${prefix} To reject it, delete this file; Evidry will not write the same scenario again.`,
  ];
  return `${top.join('\n')}\n\n${assemble(header, [c], prefix)}`;
}
