// `report` (spec section 8): runs the tests that rules are linked to, asks no model, and says what
// each rule stands on. It reads the files and the state, and writes only evidry/report.md and its own
// part of the results file.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDER } from '../files/layout.js';
import { loadAll, readMarkers } from '../files/index.js';
import { writeAtomically } from '../files/store.js';
import { pluginsFor, type ProjectPlugins } from '../plugins/registry.js';
import { createSession } from '../plugins/session.js';
import type { Project, TestRunReport } from '../plugins/types.js';
import type { Runner } from '../runner/index.js';
import type { Settings } from '../settings.js';
import { loadAllState } from '../state/index.js';
import { named } from '../unit/assemble.js';
import { buildReport, type HeldFact, type Report, type TestFact } from './model.js';
import { markdown } from './render.js';
import { loadResults, updateResults } from './results.js';

export * from './model.js';
export * from './render.js';
export * from './results.js';

export interface ReportOptions {
  repository: string;
  settings: Settings;
  runner: Runner;
  plugins?: (project: Project) => ProjectPlugins;
  now?: () => Date;
}

const slashes = (path: string) => path.replaceAll('\\', '/');

/** Held tests that are still waiting: their folder is there. A missing one was rejected. */
function heldFacts(repository: string, held: Record<string, { reason: string; date: string }>): HeldFact[] {
  const found: HeldFact[] = [];
  for (const [id, entry] of Object.entries(held)) {
    const folder = join(repository, FOLDER, 'held', id);
    let files: string[];
    try {
      files = readdirSync(folder).filter((name) => name.endsWith('.held'));
    } catch {
      continue;
    }
    const rules = new Set<string>();
    for (const file of files) {
      for (const line of readFileSync(join(folder, file), 'utf8').split(/\r?\n/)) {
        const marker = /^\s*(?:\/\/|#)\s*evidry\s*:\s*(.+?)\s*$/i.exec(line)?.[1];
        if (marker && !/records current behaviour/i.test(marker)) marker.split(/[,\s]+/).filter(Boolean).forEach((r) => rules.add(r));
      }
    }
    const kind = entry.reason.startsWith('suspected bug') ? 'suspected bug' : 'unexplained failure';
    found.push({ id, kind, reason: entry.reason.replace(/^[a-z ]+: /, ''), rules: [...rules].sort(), date: entry.date });
  }
  return found;
}

export async function runReport(options: ReportOptions): Promise<{ report: Report; text: string }> {
  const { repository, settings } = options;
  const files = loadAll(repository);
  const everything = loadAllState(repository);
  const remembered = new Map<string, string[]>();
  for (const state of Object.values(everything.byFeature)) {
    for (const [id, test] of Object.entries(state.tests)) remembered.set(id, test.rules);
  }

  // Code the confirmations relied on, as it is now.
  const wanted = new Map<string, Set<string>>();
  for (const state of Object.values(everything.byFeature)) {
    for (const memory of Object.values(state.rules)) {
      for (const entry of [...memory.confirmations, ...memory.checks]) {
        for (const label of Object.keys(entry.code)) {
          const [file, name] = label.split('::');
          if (file && name) wanted.set(file, (wanted.get(file) ?? new Set()).add(name));
        }
      }
    }
  }

  const tests: TestFact[] = [];
  const code: Record<string, string> = {};
  const notRun: { project: string; reason: string }[] = [];
  const runs = settings.repeat_runs;

  for (const project of settings.projects) {
    const plugins = (options.plugins ?? pluginsFor)(project);
    const copy = options.runner.copy();
    try {
      const session = createSession(repository, options.runner, copy, project);
      const seen = new Map<string, { test: TestRunReport['tests'][number]; passes: number; runs: number; messages: string[]; assertion: boolean }>();
      const textOf = new Map<string, string>();
      let failed: string | undefined;
      for (let n = 0; n < runs; n++) {
        const run = await plugins.runner.run(session, {});
        if (run.status !== 'completed') {
          failed = `the test run ${run.status === 'timeout' ? 'ran out of time' : 'crashed'}`;
          break;
        }
        for (const t of run.tests) {
          const entry = seen.get(t.id) ?? { test: t, passes: 0, runs: 0, messages: [], assertion: true };
          entry.runs++;
          if (t.outcome === 'passed') entry.passes++;
          else {
            if (t.outcome === 'failed' && t.failure?.assertion) entry.messages.push(t.failure.message);
            else entry.assertion = false;
          }
          seen.set(t.id, entry);
        }
      }
      if (failed) {
        notRun.push({ project: project.path, reason: failed });
        continue;
      }
      const prefix = plugins.language.commentPrefix;
      const linked = new Map<string, { rules: Set<string>; records: boolean }>();
      for (const file of new Set([...seen.values()].map((e) => e.test.file))) {
        let text: string;
        try { text = readFileSync(join(session.dir, file), 'utf8'); } catch { continue; }
        textOf.set(file, text);
        for (const marker of readMarkers(text, prefix).markers) {
          if (!marker.test) continue;
          const test = [...seen.values()].find((e) => e.test.file === file && named(e.test, marker.test!.name))?.test;
          if (!test) continue;
          const found = linked.get(test.id) ?? { rules: new Set<string>(), records: false };
          if ('rules' in marker.content) marker.content.rules.forEach((r) => found.rules.add(r));
          else found.records = true;
          linked.set(test.id, found);
        }
      }
      for (const [id, entry] of seen) {
        const marks = linked.get(id);
        const rules = new Set([...(marks?.rules ?? []), ...(remembered.get(id) ?? [])]);
        tests.push({
          project: project.path, id, file: entry.test.file, name: entry.test.name, runs: entry.runs, passes: entry.passes,
          assertion: entry.assertion, message: entry.messages[0], rules: [...rules].sort(),
          records: (marks?.records ?? false) && rules.size === 0, evidry: remembered.has(id),
        });
      }
      for (const [file, names] of wanted) {
        const inProject = project.path === '.' ? file : file.startsWith(`${slashes(project.path)}/`) ? file.slice(project.path.length + 1) : undefined;
        if (!inProject) continue;
        try {
          const lines = readFileSync(join(session.dir, inProject), 'utf8').split('\n');
          for (const fn of await plugins.language.functions(session.dir, [inProject])) {
            if (names.has(fn.name)) code[`${file}::${fn.name}`] = lines.slice(fn.startLine - 1, fn.endLine).join('\n');
          }
        } catch { /* a file that is gone leaves its functions out, which shows as code changed */ }
      }
    } finally {
      copy.dispose();
    }
  }

  const date = (options.now?.() ?? new Date()).toISOString().slice(0, 10);
  const report = buildReport({
    rules: files.rules, cases: files.cases, states: everything.byFeature, tests,
    held: heldFacts(repository, Object.assign({}, ...Object.values(everything.byFeature).map((s) => s.held))),
    code, results: loadResults(repository), notRun, date,
  });
  const text = markdown(report);
  writeAtomically(join(repository, FOLDER, 'report.md'), text);
  updateResults(repository, (results) => ({
    ...results,
    report: {
      date,
      needsPerson: report.needsPerson,
      rules: report.rules.map((r) => ({ id: r.id, state: r.state, flags: r.flags })),
      held: report.held.map((h) => ({ id: h.id, kind: h.kind, rules: h.rules })),
      conflicts: report.conflicts,
    },
  }));
  return { report, text };
}
