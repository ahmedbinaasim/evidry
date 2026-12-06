// `evidry unit <path>...` (spec sections 3 and 7), steps 1 to 7: tests are written, repaired,
// repeated, judged, and the rules they prove confirmed. What fails on an expectation is listed; it is not yet set aside.
import { join } from 'node:path';
import { dryRun, estimateTokens, formatDryRun, ModelService, money } from '../model/index.js';
import { createRunner, type Runner } from '../runner/index.js';
import { excluder } from '../runner/exclude.js';
import type { Settings } from '../settings.js';
import { proposeTests, sourceFiles, TESTS_SYSTEM, type UnitResult } from '../unit/index.js';
import type { Context, Output } from './context.js';

export interface UnitOptions {
  paths: string[];
  feature?: string;
  dryRun: boolean;
  yesSend: boolean;
  repository: string;
  settings: Settings;
}

const slashes = (path: string) => path.replaceAll('\\', '/');

export async function unit(options: UnitOptions, output: Output, context: Context, runner?: Runner): Promise<number> {
  const { repository, settings } = options;
  if (options.paths.length === 0) {
    output.err('Say which files or folders to test. "." means everything.');
    return 2;
  }
  if (options.dryRun) {
    const excluded = excluder(settings.exclude);
    const files = settings.projects.flatMap((project) =>
      sourceFiles(repository, project, options.paths, (path) => excluded(slashes(join(project.path, path)))).map((file) =>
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
    paths: options.paths,
    feature: options.feature,
    env: context.env,
    announce: (text) => output.out(text),
  });
  output.out(summary(result));
  return 0;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function summary(result: UnitResult): string {
  const lines: string[] = [];
  if (result.projects.length === 0) lines.push('No source files found for these paths.');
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
    if (p.failing.length > 0) {
      lines.push(`  ${plural(p.failing.length, 'test')} failed on what they expect, and were not kept:`);
      for (const f of p.failing) lines.push(`    ${f.name}${f.rules.length ? ` (${f.rules.join(', ')})` : ''}`);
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
