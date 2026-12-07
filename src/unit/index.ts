// `unit`, steps 1 to 6 of spec section 7: baseline, choosing rules for functions, writing tests,
// repairing what stops one running, repeating, and judging by planted bugs. The model writes; the
// core decides what is kept, and says why for each test it drops. Only new files are written.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { loadAll, nextIds, readMarkers } from '../files/index.js';
import type { Rule } from '../files/rules.js';
import { type ModelService, selectFiles, SpendLimitError } from '../model/index.js';
import { pluginsFor, type ProjectPlugins } from '../plugins/registry.js';
import { createSession, type Session } from '../plugins/session.js';
import type { Project, SourceFunction, TestRunReport } from '../plugins/types.js';
import { type Runner } from '../runner/index.js';
import { excluder } from '../runner/exclude.js';
import type { Settings } from '../settings.js';
import { fingerprint, holdTest, loadAllState, loadState, recordConfirmation, recordIds, recordTest, UNLINKED, updateState } from '../state/index.js';
import { understood } from '../qa/rules.js';
import { assemble, type Candidate, mergeHeaders, sameAssertions, verdictOf } from './assemble.js';
import {
  BREAK_SYSTEM, breakPrompt, type CaseBrief, FAILURE_SYSTEM, failurePrompt, type FunctionBrief, MATCH_SYSTEM, matchPrompt, REPAIR_SYSTEM, repairPrompt, type RuleBrief,
  TESTS_SYSTEM, testsPrompt,
} from './prompts.js';
import { breakReply, failureReply, matchReply, repairReply, testsReply } from './schema.js';
import { type Changes, touches } from './changes.js';
import { type FailureKind, heldFolder, heldText, scenarioKey, scenarioText } from './failures.js';
import { sourceFiles } from './sources.js';

export interface UnitOptions {
  repository: string;
  settings: Settings;
  service: ModelService;
  runner: Runner;
  /** Files and folders, relative to the repository. */
  paths: string[];
  /** For `diff`: only functions that these changes touch are worked on. */
  changed?: Changes;
  /** Limits the rules used to those of one feature. */
  feature?: string;
  /** For tests: other plugins. */
  plugins?: (project: Project) => ProjectPlugins;
  env?: Record<string, string | undefined>;
  /** Told what is about to happen, such as the estimated cost, before a model is called. */
  announce?: (text: string) => void;
  /** For tests: today. */
  now?: () => Date;
}

export interface KeptTest {
  id: string;
  name: string;
  file: string;
  rules: string[];
  /** Why it was kept. */
  reason: string;
  /** Unapproved rules it was written against. */
  unapproved: string[];
}

export interface Dropped {
  name: string;
  reason: string;
}

export interface ProjectOutcome {
  project: string;
  /** Baseline tests that pass every time, and those left out of every comparison. */
  baseline: { passing: number; failing: string[]; flaky: string[] };
  kept: KeptTest[];
  dropped: Dropped[];
  /** Tests that ran and failed on an expectation. Later steps decide what they mean. */
  /** Tests that ran and failed on what they expect, written to evidry/held/ and never called confirmed. */
  held: { id: string; kind: FailureKind; name: string; rules: string[]; reason: string; file: string }[];
  /** Failing tests whose scenario was already held, or rejected by deleting its file. */
  heldBefore: string[];
  /** Tests Evidry kept earlier that fail now, judged by the same conditions and left where they are. */
  later: { id: string; name: string; rules: string[]; kind: FailureKind; reason: string }[];
  /** Approved rules a kept test was shown to prove, with the change that made it fail. */
  confirmed: { rule: string; test: string; change: string }[];
  /** Approved rules with a linked test that could not be confirmed, and why. */
  unconfirmed: { rule: string; reason: string }[];
  coverage: { file: string; before?: number; after?: number }[];
  files: string[];
  notes: string[];
}

export interface UnitResult {
  projects: ProjectOutcome[];
  /** Functions that were not reached because the spending limit was. */
  notReached: string[];
  estimateUsd?: number;
  costUsd: number;
  calls: number;
}

const MATCH_BATCH = 15;
const MAX_TESTS = 8;
const REPAIR_ROUNDS = 2;
const RELATED_FILES = 3;
const RELATED_BYTES = 8000;
const slashes = (path: string) => path.replaceAll('\\', '/');
const percent = (covered: number, missed: number) => (covered + missed === 0 ? undefined : Math.round((100 * covered) / (covered + missed)));

class Stop extends Error {}

export async function proposeTests(options: UnitOptions): Promise<UnitResult> {
  const { repository, settings } = options;
  const result: UnitResult = { projects: [], notReached: [], costUsd: 0, calls: 0 };
  const excluded = excluder(settings.exclude);
  let stopped = false;
  for (const project of settings.projects) {
    if (stopped) break;
    let files = sourceFiles(repository, project, options.paths, (path) => excluded(slashes(join(project.path, path))));
    if (options.changed) files = files.filter((path) => options.changed!.has(slashes(join(project.path, path))));
    if (files.length === 0) continue;
    const copy = options.runner.copy();
    try {
      const plugins = (options.plugins ?? pluginsFor)(project);
      const session = createSession(repository, options.runner, copy, project);
      const outcome = await new ProjectRun(options, result, project, plugins, session, files).run();
      result.projects.push(outcome.outcome);
      stopped = outcome.stopped;
    } finally {
      copy.dispose();
    }
  }
  return result;
}

class ProjectRun {
  private readonly outcome: ProjectOutcome;
  private baselineFiles: string[] = [];
  private baselineIds = new Set<string>();
  private baselineFailures = new Map<string, { file: string; name: string; messages: string[]; assertion: boolean; runs: number }>();
  private baselineCoverage: NonNullable<TestRunReport['coverage']> = {};
  private baselineTexts: string[] = [];
  private keptIds = new Set<string>();
  private keptFiles: string[] = [];
  private keptRules = new Set<string>();
  private rules = new Map<string, { rule: Rule; feature: string }>();
  private confirmed = new Set<string>();

  constructor(
    private readonly options: UnitOptions,
    private readonly result: UnitResult,
    private readonly project: Project,
    private readonly plugins: ProjectPlugins,
    private readonly session: Session,
    private readonly files: string[],
  ) {
    this.outcome = {
      project: project.path,
      baseline: { passing: 0, failing: [], flaky: [] },
      kept: [], dropped: [], held: [], heldBefore: [], later: [], confirmed: [], unconfirmed: [], coverage: [], files: [], notes: [],
    };
  }

  private get runs() {
    return this.options.settings.repeat_runs;
  }

  private repoPath(path: string) {
    return slashes(join(this.project.path, path)).replace(/^\.\//, '');
  }

  private async call<T>(
    purpose: 'rule-matching' | 'test-generation' | 'test-repair' | 'rule-break' | 'failure-check',
    system: string, prompt: string, schema: Parameters<ModelService['call']>[0]['schema'], max: number,
    model?: 'main' | 'check',
  ): Promise<unknown> {
    try {
      const reply = await this.options.service.call({ purpose, system, prompt, schema, maxOutputTokens: max, model });
      this.result.calls++;
      this.result.costUsd += reply.costUsd;
      return reply.object as T;
    } catch (error) {
      if (error instanceof SpendLimitError) throw new Stop(error.message);
      throw error;
    }
  }

  async run(): Promise<{ outcome: ProjectOutcome; stopped: boolean }> {
    const { repository, settings } = this.options;
    if (!(await this.baseline())) return { outcome: this.outcome, stopped: false };

    const repo = loadAll(repository);
    for (const [feature, file] of Object.entries(repo.rules)) {
      if (this.options.feature && feature !== this.options.feature) continue;
      for (const rule of file.rules) if (rule.status !== 'retired' && rule.conflicts.length === 0) this.rules.set(rule.id, { rule, feature });
    }
    for (const state of Object.values(loadAllState(repository).byFeature)) {
      for (const [id, memory] of Object.entries(state.rules)) if (memory.confirmations.length > 0) this.confirmed.add(id);
    }
    await this.judgeLater();
    const cases: CaseBrief[] = Object.values(repo.cases).flatMap((file) =>
      file.cases.filter((c) => c.status === 'approved').map((c) => ({ id: c.id, rules: c.rules, title: c.title, steps: c.steps, expected: c.expected })),
    );

    // Functions, with what they may send.
    const found: { fn: SourceFunction; code: string; related: { path: string; text: string }[] }[] = [];
    for (const file of this.files) {
      const sent = selectFiles(repository, [this.repoPath(file)], settings, this.options.env);
      if (sent.send.length === 0) {
        this.outcome.notes.push(`${file} was not read for the model: ${sent.leftOut[0]?.reason ?? 'it cannot be sent'}.`);
        continue;
      }
      const lines = sent.send[0]!.text.split('\n');
      for (const fn of await this.plugins.language.functions(this.session.dir, [file])) {
        if (this.options.changed && !touches(this.options.changed.get(this.repoPath(file)), fn.startLine, fn.endLine)) continue;
        const related = await this.relatedOf(fn);
        found.push({ fn, code: lines.slice(fn.startLine - 1, fn.endLine).join('\n'), related });
      }
    }
    if (found.length === 0) return { outcome: this.outcome, stopped: false };

    try {
      // 2. Choose: rules named by tests that exist, then the model's matches.
      const matched = await this.match(found.map((f) => ({ fn: f.fn, code: f.code })));
      const label = (fn: SourceFunction) => `${fn.file}::${fn.name}`;
      const ordered = [...found].sort((a, b) => this.priority(a.fn, matched.get(label(a.fn)) ?? []) - this.priority(b.fn, matched.get(label(b.fn)) ?? []) || a.fn.file.localeCompare(b.fn.file) || a.fn.startLine - b.fn.startLine);

      const model = settings.model;
      const inputs = ordered.map((f) => {
        const ids = matched.get(label(f.fn)) ?? [];
        const rules = ids.map((id) => this.briefOf(id));
        return {
          ...f, rules, label: label(f.fn),
          cases: cases.filter((c) => c.rules.some((r) => ids.includes(r))),
        };
      });
      const prompts = inputs.map((i) => this.generationPrompt(i));
      if (model) {
        let total = 0;
        for (const prompt of prompts) {
          total += options_estimate(this.options.service, model.name, TESTS_SYSTEM, prompt) ?? 0;
        }
        this.result.estimateUsd = (this.result.estimateUsd ?? 0) + total;
        this.options.announce?.(`${this.project.path}: ${inputs.length} functions to test, at most about $${total.toFixed(2)} for writing tests (more if repairs are needed).`);
      }

      await this.reconfirm(inputs);

      // 3 to 6, one source file at a time.
      const byFile = new Map<string, number[]>();
      inputs.forEach((i, at) => byFile.set(i.fn.file, [...(byFile.get(i.fn.file) ?? []), at]));
      for (const [file, indexes] of byFile) {
        try {
          await this.testFile(file, indexes.map((at) => ({ ...inputs[at]!, prompt: prompts[at]! })));
        } catch (error) {
          if (!(error instanceof Stop)) throw error;
          const left = [...byFile].slice([...byFile.keys()].indexOf(file)).flatMap(([, list]) => list.map((at) => this.repoPath(inputs[at]!.label)));
          this.result.notReached.push(...left);
          this.outcome.notes.push(`Stopped at the spending limit.`);
          return { outcome: this.outcome, stopped: true };
        }
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      this.result.notReached.push(...found.map((f) => this.repoPath(`${f.fn.file}::${f.fn.name}`)));
      this.outcome.notes.push('Stopped at the spending limit.');
      return { outcome: this.outcome, stopped: true };
    }
    return { outcome: this.outcome, stopped: false };
  }

  /** What a failure that comes back the same way is: a suspected bug, or one that is not explained. */
  private async classify(rules: string[], code: string, messages: string[]): Promise<{ kind: FailureKind; reason: string }> {
    const unexplained = (reason: string) => ({ kind: 'unexplained failure' as const, reason });
    if (!messages.every((m) => m === messages[0])) return unexplained('it failed in a different way on different runs');
    const approved = rules.filter((id) => this.rules.get(id)?.rule.status === 'approved');
    if (approved.length === 0) {
      return unexplained(rules.length > 0 ? 'it is not linked to an approved rule, so it cannot show a rule broken' : 'it records current behaviour and is linked to no rule');
    }
    const object = await this.call('failure-check', FAILURE_SYSTEM, failurePrompt({
      rules: approved.map((id) => this.briefOf(id)), code, reported: messages[0]!.slice(0, 1500),
    }), failureReply, 800, 'check');
    const verdict = understood(failureReply, object, 'the check of the failing test');
    const first = messages[0]!.split('\n').find((line) => line.trim())?.trim().slice(0, 200) ?? '';
    return verdict.agrees
      ? { kind: 'suspected bug', reason: `It states ${approved.join(', ')} and fails every time on what it expects (${first}). Second check: ${verdict.reason.trim()}` }
      : unexplained(`the second check did not agree that the test states the rule correctly: ${verdict.reason.trim()} (${first})`);
  }

  /** Failing tests are held in evidry/held/, never called confirmed; a rejected scenario is not written again. */
  private async hold(rel: string, header: string, wrong: Map<Candidate, string[]>): Promise<void> {
    const { repository } = this.options;
    const prefix = this.plugins.language.commentPrefix;
    for (const [c, messages] of wrong) {
      const everything = loadAllState(repository);
      const known = new Set(Object.values(everything.byFeature).flatMap((state) => Object.values(state.held).map((h) => h.fingerprint)));
      if (known.has(scenarioKey(c))) {
        this.outcome.heldBefore.push(c.name);
        continue;
      }
      const { kind, reason } = await this.classify(c.rules, c.code, messages);
      const used = Object.values(everything.byFeature).flatMap((state) => Object.keys(state.held));
      const [id] = nextIds('HELD', 1, used, everything.highest.HELD ?? 0);
      const path = join(repository, heldFolder(id!), `${basename(rel)}.held`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, heldText(prefix, kind, reason, header, c));
      const feature = (c.rules[0] && this.rules.get(c.rules[0])?.feature) || UNLINKED;
      updateState(repository, feature, (state) =>
        recordIds(holdTest(state, id!, scenarioText(c), `${kind}: ${reason}`, this.today()), [id!]),
      );
      this.outcome.held.push({ id: id!, kind, name: c.name, rules: c.rules, reason, file: slashes(join(heldFolder(id!), `${basename(rel)}.held`)) });
    }
  }

  private today = () => (this.options.now?.() ?? new Date()).toISOString().slice(0, 10);

  /** Tests Evidry kept before that fail now: the same conditions apply, and they are left where they are. */
  private async judgeLater(): Promise<void> {
    const remembered = new Map<string, string[]>();
    for (const state of Object.values(loadAllState(this.options.repository).byFeature)) {
      for (const [id, test] of Object.entries(state.tests)) remembered.set(id, test.rules);
    }
    for (const [id, failure] of this.baselineFailures) {
      const rules = remembered.get(id);
      if (!rules || !this.outcome.baseline.failing.some((name) => name === `${failure.file}: ${failure.name}`)) continue;
      const text = readFileSync(join(this.session.dir, failure.file), 'utf8').slice(0, 8000);
      const sameWay = failure.assertion && failure.messages.length === failure.runs;
      const { kind, reason } = sameWay
        ? await this.classify(rules, text, failure.messages)
        : { kind: 'unexplained failure' as const, reason: 'it does not fail on what it expects, the same way every time' };
      this.outcome.later.push({ id, name: failure.name, rules, kind, reason });
    }
  }

  /** A confirmation made before the code changed is made again, with the tests that made it. */
  private async reconfirm(inputs: { fn: SourceFunction; label: string; code: string; rules: RuleBrief[] }[]): Promise<void> {
    const now = new Map(inputs.map((i) => [`${this.repoPath(i.fn.file)}::${i.fn.name}`, i]));
    for (const [rule, { feature, rule: written }] of this.rules) {
      if (written.status !== 'approved') continue;
      const memory = loadState(this.options.repository, feature).rules[rule];
      const current = (memory?.confirmations ?? []).filter((c) => c.wording === fingerprint(written.wording));
      const moved = current.filter((c) => Object.entries(c.code).some(([label, before]) => now.has(label) && fingerprint(now.get(label)!.code) !== before));
      if (moved.length === 0) continue;
      // The test must still pass on the code as it is now before a break can say anything.
      const tests = moved.flatMap((c) => {
        const seen = this.baselineFailures.get(c.test);
        return seen && this.baselineIds.has(c.test) ? [{ name: seen.name, file: seen.file, id: c.test }] : [];
      });
      if (tests.length === 0) {
        this.outcome.unconfirmed.push({ rule, reason: 'its code changed and the test that confirmed it no longer passes' });
        continue;
      }
      // All the code the rule was confirmed against, also what this run is not working on, so that
      // the new record does not forget any of it.
      const targets = [];
      for (const label of new Set(moved.flatMap((c) => Object.keys(c.code)))) {
        const target = now.get(label) ?? (await this.functionAt(label));
        if (target) targets.push({ ...target, rules: [this.briefOf(rule)] });
      }
      const found = await this.confirm(rule, tests, targets);
      if (!found.ok) this.outcome.unconfirmed.push({ rule, reason: `its code changed and it could not be confirmed again: ${found.reason}` });
    }
  }

  /** A function of this project by its `path::name` from the repository, if it is still there and may be sent. */
  private async functionAt(label: string) {
    const [path, name] = label.split('::');
    const prefix = this.repoPath('.') === '.' ? '' : `${this.repoPath('.')}/`;
    if (!path?.startsWith(prefix)) return undefined;
    const sent = selectFiles(this.options.repository, [path], this.options.settings, this.options.env).send[0];
    if (!sent) return undefined;
    const file = path.slice(prefix.length);
    const fn = (await this.plugins.language.functions(this.session.dir, [file])).find((f) => f.name === name);
    return fn && { fn, label: `${file}::${fn.name}`, code: sent.text.split('\n').slice(fn.startLine - 1, fn.endLine).join('\n') };
  }

  /** 7. Breaks one rule in the session's copy and sees whether a linked test fails on what it expects. */
  private async confirm(
    rule: string,
    tests: { name: string; file: string; id: string }[],
    inputs: { fn: SourceFunction; label: string; code: string; rules: RuleBrief[] }[],
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const { session } = this;
    const no = (reason: string) => ({ ok: false as const, reason });
    const targets = inputs.filter((i) => i.rules.some((r) => r.id === rule));
    if (targets.length === 0) return no('no function was matched to it');
    const object = await this.call('rule-break', BREAK_SYSTEM, breakPrompt(this.briefOf(rule), targets.map((t) => ({ file: t.fn.file, label: t.label, code: t.code }))), breakReply, 1500);
    const made = understood(breakReply, object, 'the change that breaks the rule');
    if (!made.possible) return no(made.reason.trim() || 'no suitable change was found');

    const target = targets.find((t) => t.fn.file === made.file);
    if (!target || !made.find.trim() || made.find === made.replace) return no('the change proposed was not usable');
    const path = join(session.dir, target.fn.file);
    const original = readFileSync(path, 'utf8');
    const at = original.indexOf(made.find);
    if (at < 0 || original.indexOf(made.find, at + 1) >= 0) return no('the change proposed does not match the code exactly once');
    const line = original.slice(0, at).split('\n').length;
    if (!targets.some((t) => t.fn.file === made.file && line >= t.fn.startLine && line <= t.fn.endLine)) {
      return no('the change proposed is outside the code the rule is about');
    }

    let report: TestRunReport;
    try {
      writeFileSync(path, original.slice(0, at) + made.replace + original.slice(at + made.find.length));
      report = await this.plugins.runner.run(session, { files: [...new Set(tests.map((t) => t.file))] });
    } finally {
      writeFileSync(path, original);
    }
    if (report.status !== 'completed' || report.loadErrors.some((e) => tests.some((t) => t.file === e.file))) return no('the broken code could not be run');
    const failed = tests.find((t) => verdictOf(report, t.file, t.name).kind === 'wrong');
    if (!failed) return no('every linked test still passes when the rule is broken');

    const change = `${target.fn.file} line ${line}: "${made.find.trim()}" became "${made.replace.trim()}". ${made.description.trim()}`.slice(0, 400);
    const { feature } = this.rules.get(rule)!;
    // By path from the repository, as `report` looks the functions up again.
    const code = Object.fromEntries(targets.map((t) => [`${this.repoPath(t.fn.file)}::${t.fn.name}`, t.code]));
    updateState(this.options.repository, feature, (state) =>
      recordConfirmation(state, {
        rule, wording: this.rules.get(rule)!.rule.wording, test: failed.id, change,
        date: (this.options.now?.() ?? new Date()).toISOString().slice(0, 10), code,
      }),
    );
    this.confirmed.add(rule);
    this.outcome.confirmed.push({ rule, test: failed.name, change });
    return { ok: true };
  }

  private briefOf(id: string): RuleBrief {
    const { rule } = this.rules.get(id)!;
    return { id, status: rule.status, wording: rule.wording };
  }

  /** Approved rules first, then the least covered code. */
  private priority(fn: SourceFunction, rules: string[]): number {
    const approved = rules.some((id) => this.rules.get(id)?.rule.status === 'approved') ? 0 : 1;
    const cov = coverageIn(this.baselineCoverage, fn);
    return approved * 1000 + (cov === undefined ? 0 : cov);
  }

  private generationPrompt(i: { label: string; code: string; related: { path: string; text: string }[]; rules: RuleBrief[]; cases: CaseBrief[]; fn: SourceFunction }) {
    return testsPrompt({
      label: i.label, code: i.code, related: i.related, rules: i.rules, cases: i.cases,
      framework: this.project.language === 'python'
        ? 'pytest (python). Each test is a function whose name starts with "test_", and "name" is that function name'
        : `${this.project.test_runner} (${this.project.language})`,
      testFile: 'a new file beside the existing tests',
      existing: [],
    });
  }

  private async relatedOf(fn: SourceFunction) {
    const paths = (await this.plugins.language.context(this.session.dir, fn)).slice(0, RELATED_FILES);
    const sent = selectFiles(this.options.repository, paths.map((p) => this.repoPath(p)), this.options.settings, this.options.env);
    return sent.send.map((f) => ({ path: f.path, text: f.text.slice(0, RELATED_BYTES) }));
  }

  /** 1. Baseline. */
  private async baseline(): Promise<boolean> {
    const { session } = this;
    const outcomes = new Map<string, string[]>();
    const names = new Map<string, string>();
    let first: TestRunReport | undefined;
    for (let n = 0; n < this.runs; n++) {
      const report = await this.plugins.runner.run(session, { coverage: n === 0 });
      if (report.status !== 'completed') {
        this.outcome.notes.push(`The existing tests did not finish (${report.status}), so nothing was written for this project.`);
        return false;
      }
      first ??= report;
      for (const test of report.tests) {
        outcomes.set(test.id, [...(outcomes.get(test.id) ?? []), test.outcome]);
        names.set(test.id, `${test.file}: ${test.name}`);
        const seen = this.baselineFailures.get(test.id) ?? { file: test.file, name: test.name, messages: [], assertion: true, runs: 0 };
        seen.runs++;
        if (test.outcome === 'failed' && test.failure?.assertion) seen.messages.push(test.failure.message);
        else if (test.outcome !== 'passed') seen.assertion = false;
        this.baselineFailures.set(test.id, seen);
      }
      for (const error of report.loadErrors) {
        outcomes.set(`${error.file}`, [...(outcomes.get(error.file) ?? []), 'load']);
        names.set(error.file, `${error.file}: it does not load`);
      }
    }
    this.baselineCoverage = first?.coverage ?? {};
    const testFiles = new Set<string>();
    for (const test of first?.tests ?? []) testFiles.add(test.file);
    for (const error of first?.loadErrors ?? []) testFiles.add(error.file);
    for (const [id, list] of outcomes) {
      const passes = list.filter((o) => o === 'passed').length;
      if (passes === list.length) {
        this.baselineIds.add(id);
        this.outcome.baseline.passing++;
      } else if (passes === 0) this.outcome.baseline.failing.push(names.get(id)!);
      else this.outcome.baseline.flaky.push(names.get(id)!);
    }
    this.baselineFiles = [...testFiles].sort();
    this.baselineTexts = this.baselineFiles.map((file) => {
      try { return readFileSync(join(session.dir, file), 'utf8'); } catch { return ''; }
    });
    return true;
  }

  /** 2. Rules for functions: those of tests that carry rule IDs, else the model's. */
  private async match(functions: { fn: SourceFunction; code: string }[]): Promise<Map<string, string[]>> {
    const known = new Map<string, string[]>();
    const label = (fn: SourceFunction) => `${fn.file}::${fn.name}`;
    const prefix = this.plugins.language.commentPrefix;
    const marked: { rules: string[]; body: string }[] = [];
    for (const text of this.baselineTexts) {
      const { markers } = readMarkers(text, prefix);
      const lines = text.split('\n');
      markers.forEach((marker, at) => {
        if (!('rules' in marker.content) || !marker.test) return;
        const end = Math.min(...markers.slice(at + 1).map((m) => m.line).filter((l) => l > marker.test!.line), lines.length);
        marked.push({ rules: marker.content.rules, body: lines.slice(marker.test.line, end).join('\n') });
      });
    }
    for (const { fn } of functions) {
      const own = new RegExp(`\\b${fn.name.split('.').at(-1)!.replace(/\W/g, '')}\\b`);
      const ids = [...new Set(marked.filter((m) => own.test(m.body)).flatMap((m) => m.rules))].filter((id) => this.rules.has(id));
      if (ids.length > 0) known.set(label(fn), ids);
    }
    const open = functions.filter((f) => !known.has(label(f.fn)));
    if (open.length === 0 || this.rules.size === 0) return known;
    const rules = [...this.rules.keys()].map((id) => this.briefOf(id));
    for (let at = 0; at < open.length; at += MATCH_BATCH) {
      const batch = open.slice(at, at + MATCH_BATCH);
      const briefs: FunctionBrief[] = batch.map((f) => ({ label: label(f.fn), code: f.code }));
      const object = await this.call('rule-matching', MATCH_SYSTEM, matchPrompt(briefs, rules), matchReply, 3000);
      for (const item of understood(matchReply, object, 'the rules for the functions').functions) {
        if (!briefs.some((b) => b.label === item.name)) continue;
        const ids = [...new Set(item.rules.map((r) => r.trim()))].filter((id) => this.rules.has(id));
        if (ids.length > 0) known.set(item.name, ids);
      }
    }
    return known;
  }

  /** 3 to 6 for the functions of one source file. */
  private async testFile(
    source: string,
    inputs: { fn: SourceFunction; label: string; code: string; rules: RuleBrief[]; cases: CaseBrief[]; prompt: string }[],
  ): Promise<void> {
    const { session, plugins } = this;
    const prefix = plugins.language.commentPrefix;
    const drop = (name: string, reason: string) => this.outcome.dropped.push({ name, reason });

    // 3. Generate.
    let header = '';
    let candidates: Candidate[] = [];
    const taken = new Set<string>();
    for (const input of inputs) {
      const object = await this.call('test-generation', TESTS_SYSTEM, input.prompt, testsReply, 6000);
      const reply = understood(testsReply, object, 'the tests');
      header = mergeHeaders(header, reply.header);
      for (const made of reply.tests.slice(0, MAX_TESTS)) {
        const ids = [...new Set(made.rules.map((r) => r.trim()))];
        const allowed = input.rules.map((r) => r.id);
        const stray = ids.find((id) => !allowed.includes(id));
        const name = made.name.trim();
        if (!name || !made.code.trim()) drop(name || '(no name)', 'it has no name or no code');
        else if (!made.code.includes(name)) drop(name, 'its code does not declare a test of that name');
        else if (stray) drop(name, `it names a rule that was not on the list: ${stray}`);
        else if (taken.has(name)) drop(name, 'another new test has the same name');
        else {
          taken.add(name);
          candidates.push({
            name, rules: ids, code: made.code, target: input.label,
            unapproved: ids.filter((id) => this.rules.get(id)?.rule.status === 'proposed'),
          });
        }
      }
    }
    if (candidates.length === 0) return;

    const rel = await plugins.language.testFile(session.dir, source);
    const write = (text: string) => {
      mkdirSync(dirname(join(session.dir, rel)), { recursive: true });
      writeFileSync(join(session.dir, rel), text);
    };
    const text = () => assemble(header, candidates, prefix);
    const clean = () => rmSync(join(session.dir, rel), { force: true });

    // 4. Run, and repair only what stops a test running.
    let report: TestRunReport;
    // How each test came out in every run, so that a mixed result is seen as flaky wherever it shows.
    const history = new Map<Candidate, boolean[]>();
    const observe = (rep: TestRunReport) => {
      for (const c of candidates) history.set(c, [...(history.get(c) ?? []), verdictOf(rep, rel, c.name).kind === 'passed']);
    };
    for (let round = 0; ; round++) {
      write(text());
      report = await plugins.runner.run(session, { files: [rel] });
      observe(report);
      const broken = candidates.filter((c) => verdictOf(report, rel, c.name).kind === 'broken');
      if (broken.length === 0 || round === REPAIR_ROUNDS) break;
      const fileWide = broken.some((c) => (verdictOf(report, rel, c.name) as { fileWide: boolean }).fileWide);
      for (const c of fileWide ? broken.slice(0, 1) : broken) {
        const verdict = verdictOf(report, rel, c.name) as { message: string };
        const object = await this.call('test-repair', REPAIR_SYSTEM, repairPrompt({
          header, code: c.code, reported: verdict.message.slice(0, 2000), framework: this.project.test_runner,
        }), repairReply, 3000);
        const fixed = understood(repairReply, object, 'the repaired test');
        if (!fixed.code.includes(c.name) || !sameAssertions(c.code, fixed.code)) {
          candidates = candidates.filter((x) => x !== c);
          drop(c.name, 'the repair changed what the test expects, or its name');
          continue;
        }
        c.code = fixed.code;
        history.delete(c);
        header = fileWide ? fixed.header : mergeHeaders(header, fixed.header);
      }
    }

    const passing: Candidate[] = [];
    const ids = new Map<Candidate, string>();
    const wrong = new Map<Candidate, string[]>();
    for (const c of candidates) {
      const verdict = verdictOf(report, rel, c.name);
      const seen = history.get(c) ?? [];
      if (verdict.kind === 'wrong' && seen.includes(true)) drop(c.name, 'it did not pass every time, so it is flaky or depends on other tests');
      else if (verdict.kind === 'passed') { passing.push(c); ids.set(c, verdict.id); }
      else if (verdict.kind === 'wrong') wrong.set(c, [verdict.message]);
      else drop(c.name, verdict.kind === 'broken' ? `it could not run, even after repair: ${verdict.message.slice(0, 200)}` : `it did not pass: ${verdict.message.slice(0, 200)}`);
    }
    if (passing.length === 0 && wrong.size === 0) { clean(); return; }

    // 5. Repeat: alone, and with the existing tests. Mixed results mean flaky.
    let stable = [...passing];
    const together = [rel, ...this.baselineFiles, ...this.keptFiles];
    const settle = (rep: TestRunReport) => {
      observe(rep);
      for (const c of [...stable]) {
        if (history.get(c)!.includes(false)) {
          stable = stable.filter((x) => x !== c);
          drop(c.name, 'it did not pass every time, so it is flaky or depends on other tests');
        } else ids.set(c, (verdictOf(rep, rel, c.name) as { id: string }).id);
      }
      // A failure counts only if it comes again, the same way, every time.
      for (const [c, messages] of [...wrong]) {
        const verdict = verdictOf(rep, rel, c.name);
        if (verdict.kind === 'wrong') messages.push(verdict.message);
        else {
          wrong.delete(c);
          drop(c.name, 'it did not fail every time, so it is flaky or depends on other tests');
        }
      }
    };
    for (let n = 1; n < this.runs && (stable.length > 0 || wrong.size > 0); n++) settle(await plugins.runner.run(session, { files: [rel] }));
    await this.hold(rel, header, wrong);
    for (let n = 0; n < this.runs && stable.length > 0; n++) settle(await plugins.runner.run(session, { files: together }));
    if (stable.length === 0) { clean(); return; }

    // 6. Judge, by the planted bugs that nothing else catches.
    const keep = new Map<Candidate, string>();
    const targets = [...new Map(inputs.map((i) => [i.fn.name, i.fn])).values()];
    const covered = new Set([...this.baselineIds, ...this.keptIds]);
    try {
      const planted = await plugins.language.plantBugs(session, plugins.runner, {
        functions: targets,
        testFiles: [...this.baselineFiles, ...this.keptFiles, rel],
        skip: [...this.baselineFailures].filter(([id]) => !this.baselineIds.has(id)).map(([, t]) => ({ file: t.file, name: t.name })),
        limitPerFunction: this.options.settings.planted_bugs_per_function,
        timeoutSeconds: 900,
      });
      const byId = new Map(stable.map((c) => [ids.get(c)!, c]));
      for (const { mutants } of Object.values(planted.files)) {
        for (const mutant of mutants) {
          if (mutant.status !== 'Killed') continue;
          // Only tests that pass on the real code can be said to catch a bug: a test that fails anyway,
          // or on and off, fails on every mutant and shows nothing.
          const killers = (mutant.killedBy ?? []).filter((id) => covered.has(id) || byId.has(id));
          if (killers.some((id) => covered.has(id))) continue;
          const mine = stable.filter((c) => killers.includes(ids.get(c)!));
          if (mine.length === 0 || mine.some((c) => keep.has(c))) continue;
          keep.set(mine[0]!, `catches a planted bug the other tests miss (${mutant.mutatorName} at line ${mutant.location.start.line}: ${mutant.replacement})`);
        }
      }
    } catch (error) {
      this.outcome.notes.push(`Bugs could not be planted in ${source}: ${(error as Error).message.split('\n')[0]}`);
    }
    for (const [c] of keep) for (const id of c.rules) this.keptRules.add(id);
    // An approved rule that nothing has confirmed is also reason enough, until rules are confirmed.
    for (const c of stable) {
      if (keep.has(c)) continue;
      const first = c.rules.find((id) => this.rules.get(id)?.rule.status === 'approved' && !this.confirmed.has(id) && !this.keptRules.has(id));
      if (first) {
        keep.set(c, `is the first test for approved rule ${first}`);
        this.keptRules.add(first);
      }
    }
    for (const c of stable) if (!keep.has(c)) drop(c.name, 'it catches no planted bug that the other tests miss, and confirms no rule that nothing else has; added coverage alone is not enough');

    // 7. Confirm approved rules: break each one in the copy, and see the linked test fail.
    candidates = stable.filter((c) => keep.has(c));
    if (candidates.length > 0) {
      write(text());
      const rules = new Map<string, Candidate[]>();
      for (const c of candidates) {
        for (const id of c.rules) {
          if (this.rules.get(id)?.rule.status === 'approved' && !this.confirmed.has(id)) rules.set(id, [...(rules.get(id) ?? []), c]);
        }
      }
      for (const [rule, tests] of rules) {
        const found = await this.confirm(rule, tests.map((c) => ({ name: c.name, file: rel, id: ids.get(c)! })), inputs);
        if (found.ok) continue;
        this.outcome.unconfirmed.push({ rule, reason: found.reason });
        // A test kept only for this rule has nothing else to show.
        for (const c of tests) {
          if (keep.get(c)?.startsWith('is the first test for approved rule') && keep.get(c)!.endsWith(rule)) {
            keep.delete(c);
            drop(c.name, `it was kept only for ${rule}, which could not be confirmed: ${found.reason}`);
          }
        }
      }
    }

    // Write only what was kept, as a new file.
    const kept = stable.filter((c) => keep.has(c));
    if (kept.length === 0) { clean(); return; }
    candidates = kept;
    const finalText = text();
    write(finalText);
    const real = join(this.options.repository, this.project.path, rel);
    mkdirSync(dirname(real), { recursive: true });
    writeFileSync(real, finalText);
    this.outcome.files.push(this.repoPath(rel));
    this.keptFiles.push(rel);

    const withState = new Map<string, Candidate[]>();
    for (const c of kept) {
      this.keptIds.add(ids.get(c)!);
      this.outcome.kept.push({ id: ids.get(c)!, name: c.name, file: rel, rules: c.rules, reason: keep.get(c)!, unapproved: c.unapproved });
      const feature = (c.rules[0] && this.rules.get(c.rules[0])?.feature) || UNLINKED;
      withState.set(feature, [...(withState.get(feature) ?? []), c]);
    }
    for (const [feature, list] of withState) {
      updateState(this.options.repository, feature, (state) => {
        for (const c of list) state = recordTest(state, ids.get(c)!, c.code, c.rules);
        return state;
      });
    }

    // Coverage is reported, though it never decides.
    const after = await plugins.runner.run(session, { files: [...this.baselineFiles, ...this.keptFiles], coverage: true });
    this.outcome.coverage.push({
      file: source,
      before: coverageOfFile(this.baselineCoverage, source),
      after: coverageOfFile(after.coverage ?? {}, source),
    });
  }
}

function options_estimate(service: ModelService, model: string, system: string, prompt: string): number | undefined {
  return service.budget.estimate(model, { system, prompt, schema: testsReply, maxOutputTokens: 6000 }).costUsd;
}

const find = (coverage: NonNullable<TestRunReport['coverage']>, file: string) =>
  Object.entries(coverage).find(([path]) => path === file || path.endsWith(`/${file}`))?.[1];

function coverageOfFile(coverage: NonNullable<TestRunReport['coverage']>, file: string): number | undefined {
  const c = find(coverage, file);
  return c && percent(c.covered.length, c.missed.length);
}

function coverageIn(coverage: NonNullable<TestRunReport['coverage']>, fn: SourceFunction): number | undefined {
  const c = find(coverage, fn.file);
  if (!c) return undefined;
  const within = (line: number) => line >= fn.startLine && line <= fn.endLine;
  return percent(c.covered.filter(within).length, c.missed.filter(within).length);
}

export { sourceFiles } from './sources.js';
export { TESTS_SYSTEM } from './prompts.js';
export { changedSince, DiffProblem } from './changes.js';
