// `evidry unit <path>...` (spec sections 3 and 7), steps 1 to 8: tests are written, repaired,
// repeated, judged, the rules they prove confirmed, and failing ones held.
// `evidry diff <branch>` is the same, for the functions the current branch changed.
import { join } from 'node:path';
import { dryRun, estimateTokens, formatDryRun, ModelService, money } from '../model/index.js';
import { updateResults } from '../report/results.js';
import { createRunner, type Runner } from '../runner/index.js';
import { excluder } from '../runner/exclude.js';
import type { Settings } from '../settings.js';
import { changedSince, proposeTests, sourceFiles, TESTS_SYSTEM, type UnitResult } from '../unit/index.js';
import type { Context, Output } from './context.js';

export interface UnitOptions {
  paths: string[];
  /** For `diff`: the branch to compare with. Paths are then the changed files. */
  against?: string;
  feature?: string;
  dryRun: boolean;
  yesSend: boolean;
  repository: string;
  settings: Settings;
}

const slashes = (path: string) => path.replaceAll('\\', '/');

export async function unit(options: UnitOptions, output: Output, context: Context, runner?: Runner): Promise<number> {
  const { repository, settings } = options;
  const changed = options.against === undefined ? undefined : changedSince(repository, options.against);
  const paths = changed ? [...changed.keys()] : options.paths;
  if (changed && !settings.projects.some((project) => sourceFiles(repository, project, paths).length > 0)) {
    output.out(`No source files changed since this branch left ${options.against}.`);
    return 0;
  }
  if (paths.length === 0) {
    output.err('Say which files or folders to test. "." means everything.');
    return 2;
  }
  if (options.dryRun) {
    const excluded = excluder(settings.exclude);
    const files = settings.projects.flatMap((project) =>
      sourceFiles(repository, project, paths, (path) => excluded(slashes(join(project.path, path)))).map((file) =>
        slashes(join(project.path, file)).replace(/^\.\//, ''),
      ),
    );
    output.out(formatDryRun(dryRun({ repository, settings, files, instructionTokens: estimateTokens(TESTS_SYSTEM) + 500, env: context.env })));
    return 0;
  }

  const service = new ModelService({ repository, settings, env: context.env, ask: context.ask, yesSend: options.yesSend });
  const active = runner ?? (await createRunner(repository, settings));
  for (const warning of active.warnings) output.err(warning);
  const result = await proposeTests({
    repository,
    settings,
    service,
    runner: active,
    paths,
    changed,
    feature: options.feature,
    env: context.env,
    announce: (text) => output.out(text),
  });
  updateResults(repository, (results) => ({
    ...results,
    unit: {
      date: new Date().toISOString().slice(0, 10),
      notReached: result.notReached,
      projects: result.projects.map((p) => ({
        project: p.project, dropped: p.dropped, unconfirmed: p.unconfirmed, notes: p.notes,
        baseline: p.baseline, kept: p.kept.map((t) => t.name), held: p.held.map((h) => h.id),
      })),
    },
  }));
  output.out(summary(result));
  // Findings that need a person: a suspected bug, a failure nobody can explain, a kept test that now fails.
  return result.projects.some((p) => p.held.length > 0 || p.later.length > 0) ? 1 : 0;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function summary(result: UnitResult): string {
  const lines: string[] = [];
  if (result.projects.length === 0) lines.push('No source files found for these paths.');
  else if (result.calls === 0 && result.notReached.length === 0 && result.projects.every((p) => p.kept.length === 0)) lines.push('No functions to work on.');
  for (const p of result.projects) {
    const b = p.baseline;
    lines.push(`${p.project}: ${plural(b.passing, 'existing test')} pass.`);
    if (b.failing.length > 0) lines.push(`  Left out of every comparison, as they fail: ${b.failing.join('; ')}`);
    if (b.flaky.length > 0) lines.push(`  Left out of every comparison, as they are flaky: ${b.flaky.join('; ')}`);
    lines.push(p.kept.length > 0 ? `  ${plural(p.kept.length, 'new test')} kept, in ${p.files.join(', ')}` : '  No new tests kept.');
    for (const t of p.kept) {
      lines.push(`    ${t.name}: ${t.reason}${t.unapproved.length ? ` (depends on unapproved ${t.unapproved.join(', ')})` : ''}`);
    }
    for (const c of p.confirmed) lines.push(`  ${c.rule} confirmed: "${c.test}" fails when the code is changed. ${c.change}`);
    for (const u of p.unconfirmed) lines.push(`  ${u.rule} stays linked, not confirmed: ${u.reason}`);
    if (p.dropped.length > 0) {
      lines.push(`  ${plural(p.dropped.length, 'test')} left out:`);
      for (const d of p.dropped) lines.push(`    ${d.name}: ${d.reason}`);
    }
    for (const h of p.held) {
      lines.push(`  ${h.kind === 'suspected bug' ? 'Suspected bug' : 'Unexplained failure'} (${h.rules.join(', ') || 'no rule'}): "${h.name}", held in ${h.file}`);
      lines.push(`    ${h.reason}`);
    }
    if (p.heldBefore.length > 0) lines.push(`  ${plural(p.heldBefore.length, 'failing test')} not written again, as the same scenario is held or was rejected: ${p.heldBefore.join('; ')}`);
    for (const l of p.later) {
      lines.push(`  Kept test "${l.name}" fails now: ${l.kind} (${l.rules.join(', ') || 'no rule'}). ${l.reason} It is left where it is.`);
    }
    for (const c of p.coverage) {
      if (c.before !== undefined || c.after !== undefined) {
        lines.push(`  Coverage of ${c.file}: ${c.before ?? '?'}% before, ${c.after ?? '?'}% after.`);
      }
    }
    for (const note of p.notes) lines.push(`  ${note}`);
  }
  if (result.notReached.length > 0) lines.push(`Not reached: ${result.notReached.join(', ')}`);
  lines.push(`${plural(result.calls, 'model call')}, about $${money(result.costUsd)}.`);
  return lines.join('\n');
}
