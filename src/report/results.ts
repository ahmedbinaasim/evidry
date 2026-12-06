// The latest results, kept for `report` (spec section 9): evidry/local/results.json, versioned and
// machine-readable. `qa` and `unit` each write their own part; `report` writes its own.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { FOLDER } from '../files/layout.js';
import { FileProblem, writeAtomically } from '../files/store.js';

/** The format of the results file; one of a newer format is not guessed at. */
export const RESULTS_VERSION = 1;

const dropped = z.object({ what: z.string(), reason: z.string() });

const schema = z.looseObject({
  version: z.literal(RESULTS_VERSION),
  qa: z.looseObject({ date: z.string(), dropped: z.array(dropped), skipped: z.array(z.object({ rule: z.string(), reason: z.string() })) }).optional(),
  unit: z
    .looseObject({
      date: z.string(),
      notReached: z.array(z.string()),
      projects: z.array(
        z.looseObject({
          project: z.string(),
          dropped: z.array(z.object({ name: z.string(), reason: z.string() })),
          unconfirmed: z.array(z.object({ rule: z.string(), reason: z.string() })),
          notes: z.array(z.string()),
        }),
      ),
    })
    .optional(),
  report: z.looseObject({ date: z.string() }).optional(),
});

export type Results = z.infer<typeof schema>;

export const resultsPath = (repository: string) => join(repository, FOLDER, 'local', 'results.json');

export function loadResults(repository: string): Results {
  const path = resultsPath(repository);
  if (!existsSync(path)) return { version: RESULTS_VERSION };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // Results are only a record of the last run; a broken file is replaced, not a reason to stop.
    return { version: RESULTS_VERSION };
  }
  const found = schema.safeParse(raw);
  if (found.success) return found.data;
  const version = (raw as { version?: unknown } | null)?.version;
  if (typeof version === 'number' && version > RESULTS_VERSION) {
    throw new FileProblem(path, [`it is of a newer format (${version}) than this Evidry understands`]);
  }
  return { version: RESULTS_VERSION };
}

export function updateResults(repository: string, change: (results: Results) => Results): Results {
  const after = change(loadResults(repository));
  writeAtomically(resultsPath(repository), `${JSON.stringify(after, null, 2)}\n`);
  return after;
}
