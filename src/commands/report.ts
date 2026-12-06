// `evidry report` (spec section 8): re-runs the linked tests, calls no model, and writes evidry/report.md.
import { runReport, summary } from '../report/index.js';
import { createRunner, type Runner } from '../runner/index.js';
import type { Settings } from '../settings.js';
import type { Context, Output } from './context.js';

export interface ReportCommandOptions {
  repository: string;
  settings: Settings;
}

export async function reportCommand(options: ReportCommandOptions, output: Output, _context: Context, runner?: Runner): Promise<number> {
  const active = runner ?? (await createRunner(options.repository, options.settings));
  for (const warning of active.warnings) output.err(warning);
  const { report } = await runReport({ repository: options.repository, settings: options.settings, runner: active });
  output.out(summary(report));
  // Findings that need a person: a suspected bug, an unexplained or unjudged failure, a conflict.
  return report.needsPerson ? 1 : 0;
}
