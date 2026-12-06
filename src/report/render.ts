// `evidry/report.md` and the short summary for the terminal (spec section 8).
import { type Report, type RuleState, statusOf, type TestFact } from './model.js';

const STATES: RuleState[] = ['Contradicted', 'Confirmed', 'Linked', 'Untested', 'Not approved', 'Retired'];
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const one = (text: string) => text.replace(/\s+/g, ' ').trim();

export function counts(report: Report): Record<RuleState, number> {
  const found = Object.fromEntries(STATES.map((s) => [s, 0])) as Record<RuleState, number>;
  for (const rule of report.rules) found[rule.state]++;
  return found;
}

export function summary(report: Report): string {
  const lines: string[] = [];
  const found = counts(report);
  const shown = STATES.filter((s) => found[s] > 0).map((s) => `${found[s]} ${s.toLowerCase()}`);
  lines.push(`${plural(report.rules.length, 'rule')}${shown.length ? `: ${shown.join(', ')}` : ''}.`);
  const flagged = report.rules.filter((r) => r.flags.length > 0);
  for (const rule of flagged) lines.push(`  ${rule.id}: ${rule.flags.join(', ')}`);
  for (const h of report.held) lines.push(`${h.kind === 'suspected bug' ? 'Suspected bug' : 'Unexplained failure'} ${h.id} (${h.rules.join(', ') || 'no rule'}): ${one(h.reason).slice(0, 160)}`);
  if (report.unjudged.length > 0) lines.push(`${plural(report.unjudged.length, 'test')} failing, not yet judged: ${report.unjudged.map((t) => t.name).join('; ')}`);
  if (report.conflicts.length > 0) lines.push(`${plural(report.conflicts.length, 'rule conflict')}: ${report.conflicts.map((c) => `${c.a} and ${c.b}`).join('; ')}`);
  if (report.failingTests.length - report.unjudged.length > 0) lines.push(`${plural(report.failingTests.length - report.unjudged.length, 'test')} already failing, left out of comparisons.`);
  if (report.flakyTests.length > 0) lines.push(`${plural(report.flakyTests.length, 'flaky test')}.`);
  for (const n of report.notRun) lines.push(`Tests of ${n.project} were not run: ${n.reason}`);
  lines.push('Written evidry/report.md.');
  return lines.join('\n');
}

const testLine = (t: TestFact) => `- ${t.name} (${t.file})${t.records ? ' — records current behaviour' : ''}`;

export function markdown(report: Report): string {
  const out: string[] = [`# Evidry report`, '', `Made on ${report.date}. Evidry confirms nothing by itself: every line below says what it rests on.`, ''];
  const found = counts(report);
  out.push('## Rules', '', STATES.map((s) => `${s}: ${found[s]}`).join(' · '), '');
  if (report.rules.length > 0) {
    out.push('| Rule | State | Flags | Tests | Cases |', '|---|---|---|---|---|');
    for (const r of report.rules) {
      const tests = r.tests.map((t) => `${t.name} (${t.status})${t.records ? ' *' : ''}`).join('; ') || '—';
      out.push(`| ${r.id} ${one(r.title)} | ${r.state} | ${r.flags.join(', ') || '—'} | ${tests} | ${r.cases.join(', ') || '—'} |`);
    }
    out.push('');
    for (const r of report.rules.filter((x) => x.evidence.length > 0)) {
      out.push(`### ${r.id}`, '', ...r.evidence.map((e) => `- ${one(e)}`), '');
    }
  } else out.push('No rules yet.', '');

  const section = (title: string, lines: string[], none: string) => out.push(`## ${title}`, '', ...(lines.length ? lines : [none]), '');
  section(
    'Suspected bugs and unexplained failures',
    report.held.map((h) => `- **${h.kind}** ${h.id} (${h.rules.join(', ') || 'no rule'}), held in evidry/held/${h.id}/: ${one(h.reason)}`),
    'None.',
  );
  section(
    'Failing, not yet judged',
    report.unjudged.map((t) => `${testLine(t)}: ${one(t.message ?? 'it fails')}`),
    'None. The next `unit` or `diff` run judges these.',
  );
  section('Conflicts', report.conflicts.map((c) => `- ${c.a} and ${c.b}: neither can raise a suspected bug until one changes.`), 'None.');
  section(
    'Stale',
    [...report.staleRules.map((id) => `- Rule ${id}: marks are for older wording.`), ...report.staleCases.map((id) => `- Case ${id}: a rule it names was reworded or removed.`)],
    'None.',
  );
  section(
    'Retired rules still referenced',
    report.retiredReferenced.map((r) => `- ${r.rule}: ${r.by.join(', ')}`),
    'None.',
  );
  section('Flaky tests', report.flakyTests.map((t) => `${testLine(t)}: passed ${t.passes} of ${t.runs} runs`), 'None.');
  section('Tests already failing', report.failingTests.filter((t) => !report.unjudged.includes(t)).map(testLine), 'None.');
  section('Tests that record current behaviour', report.recording.map((t) => `${testLine(t)} (${statusOf(t)})`), 'None.');
  section('Left out of the last runs, and why', report.dropped.map((d) => `- ${d.source}: ${one(d.what)} — ${one(d.reason)}`), 'Nothing recorded.');
  if (report.notRun.length > 0) section('Not run', report.notRun.map((n) => `- ${n.project}: ${n.reason}`), '');
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
