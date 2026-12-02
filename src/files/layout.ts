// Where Evidry's own files live in a repository (spec section 4).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const FOLDER = 'evidry';

/**
 * A feature name becomes a file name, and the model suggests it, so it is held to plain
 * lowercase words: no folders, dots or anything the file system treats specially.
 */
const FEATURE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function checkFeature(feature: string): string {
  if (!FEATURE.test(feature)) {
    throw new Error(`"${feature}" is not a feature name: use lowercase letters, digits and dashes.`);
  }
  return feature;
}

export type Kind = 'rules' | 'cases';

export const featurePath = (repository: string, kind: Kind, feature: string) =>
  join(repository, FOLDER, kind, `${checkFeature(feature)}.md`);

/** The features that have a file of this kind, in a stable order. */
export function listFeatures(repository: string, kind: Kind): string[] {
  const folder = join(repository, FOLDER, kind);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith('.md') && FEATURE.test(name.slice(0, -3)))
    .map((name) => name.slice(0, -3))
    .sort();
}
