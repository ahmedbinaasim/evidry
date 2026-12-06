// `evidry qa <file>...` (spec sections 3, 5 and 6). For now it reads requirement files and writes
// rules, open questions, conflicts and proposed changes; QA cases follow in the next task.
import { dryRun, formatDryRun, ModelService, money, estimateTokens } from '../model/index.js';
import { type CasesResult, proposeCases, proposeRules, readRequirements, type RulesResult, RULES_SYSTEM } from '../qa/index.js';
import { updateResults } from '../report/results.js';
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
  const cases = await proposeCases({ repository, service, features: result.files.map((file) => file.feature) });
  updateResults(repository, (results) => ({
    ...results,
    qa: {
      date: new Date().toISOString().slice(0, 10),
      dropped: [
        ...result.dropped.map((d) => ({ what: `${d.file}: ${d.what}`, reason: d.reason })),
        ...cases.dropped.map((d) => ({ what: d.what, reason: d.reason })),
      ],
      skipped: cases.skipped,
    },
  }));
  output.out(summary(result, cases));
  return result.conflicts.length > 0 ? 1 : 0;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function summary(result: RulesResult, cases?: CasesResult): string {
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
  if (cases) {
    const files = [...new Set(cases.added.map((c) => c.feature))].map((f) => `evidry/cases/${f}.md`).join(', ');
    const first = cases.added[0];
    lines.push(
      first
        ? `${plural(cases.added.length, 'case')} proposed (${first.id}${cases.added.length > 1 ? ` to ${cases.added.at(-1)!.id}` : ''}). In ${files}`
        : 'No new cases.',
    );
    if (cases.stale.length > 0) {
      lines.push(
        `${plural(cases.stale.length, 'case')} out of date, as their rules were reworded: ${cases.stale.join(', ')}. They are kept as they are.`,
      );
    }
    for (const s of cases.skipped) lines.push(`  No cases for ${s.rule}: ${s.reason}.`);
    if (cases.dropped.length > 0) {
      lines.push(`${plural(cases.dropped.length, 'case')} left out:`);
      for (const d of cases.dropped) lines.push(`  ${d.what} (${d.reason})`);
    }
  }
  if (result.files.some((f) => f.added.length > 0)) {
    lines.push('Read the proposed rules and cases, and set "Status: approved" on those that are right.');
  }
  const calls = result.calls + (cases?.calls ?? 0);
  lines.push(`${plural(calls, 'model call')}, about $${money(result.costUsd + (cases?.costUsd ?? 0))}.`);
  return lines.join('\n');
}
