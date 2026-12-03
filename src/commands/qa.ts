// `evidry qa <file>...` (spec sections 3, 5 and 6). For now it reads requirement files and writes
// rules, open questions, conflicts and proposed changes; QA cases follow in the next task.
import { dryRun, formatDryRun, ModelService, money, estimateTokens } from '../model/index.js';
import { proposeRules, readRequirements, type RulesResult, RULES_SYSTEM } from '../qa/index.js';
import type { Settings } from '../settings.js';
import type { Context, Output } from './context.js';

export interface QaOptions {
  files: string[];
  dryRun: boolean;
  yesSend: boolean;
  repository: string;
  settings: Settings;
}

export async function qa(options: QaOptions, output: Output, context: Context): Promise<number> {
  const { repository, settings } = options;
  if (options.dryRun) {
    const documents = readRequirements({ repository, settings, files: options.files, env: context.env });
    output.out(
      formatDryRun(
        dryRun({
          repository,
          settings,
          files: documents.map((d) => d.path),
          instructionTokens: estimateTokens(RULES_SYSTEM) + 300,
          env: context.env,
        }),
      ),
    );
    return 0;
  }

  const service = new ModelService({
    repository,
    settings,
    env: context.env,
    ask: context.ask,
    yesSend: options.yesSend,
  });
  const result = await proposeRules({ repository, settings, service, files: options.files, env: context.env });
  output.out(summary(result));
  return result.conflicts.length > 0 ? 1 : 0;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function summary(result: RulesResult): string {
  const lines: string[] = [];
  for (const file of result.files) {
    const parts = [
      file.added.length > 0
        ? `${plural(file.added.length, 'rule')} proposed (${file.added[0]!.id}${file.added.length > 1 ? ` to ${file.added.at(-1)!.id}` : ''})`
        : 'no new rules',
      ...(file.questions.length > 0 ? [plural(file.questions.length, 'open question')] : []),
      ...(file.proposedChanges.length > 0 ? [`proposed changes for ${file.proposedChanges.join(', ')}`] : []),
      ...(file.unchanged > 0 ? [`${file.unchanged} already written down`] : []),
    ];
    lines.push(`${file.source}: ${parts.join(', ')}. In evidry/rules/${file.feature}.md`);
  }
  if (result.conflicts.length > 0) {
    lines.push(`${plural(result.conflicts.length, 'conflict')} found; neither rule can raise a suspected bug until one changes:`);
    for (const c of result.conflicts) lines.push(`  ${c.a} and ${c.b}: ${c.reason}`);
  }
  if (result.dropped.length > 0) {
    lines.push(`${plural(result.dropped.length, 'statement')} left out:`);
    for (const d of result.dropped) lines.push(`  ${d.file}: ${d.what} (${d.reason})`);
  }
  if (result.files.some((f) => f.added.length > 0)) {
    lines.push('Read the proposed rules and set "Status: approved" on those that are right.');
  }
  lines.push(`${plural(result.calls, 'model call')}, about $${money(result.costUsd)}.`);
  return lines.join('\n');
}
