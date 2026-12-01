// Stub plugins for plain CommonJS JavaScript: small and crude, but real. They run code through
// the safe runner, so the shared checks are exercised the way a true plugin would be.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  FileCoverage,
  LanguagePlugin,
  Mutant,
  Project,
  SourceFunction,
  TestRunnerPlugin,
  TestRunReport,
} from '../../../src/plugins/types.js';

const shim = fileURLToPath(new URL('./shim.cjs', import.meta.url));
const RESULT = '.stub-result.json';
const COVERAGE = '.stub-coverage';

const lines = (path: string) => readFileSync(path, 'utf8').split('\n');
const filesIn = (root: string, folder: string, ending: string) =>
  existsSync(join(root, folder))
    ? readdirSync(join(root, folder))
        .filter((name) => name.endsWith(ending))
        .map((name) => `${folder}/${name}`)
        .sort()
    : [];

interface V8Script {
  url: string;
  functions: { ranges: { startOffset: number; endOffset: number; count: number }[] }[];
}

/** Line coverage from what Node itself records: the narrowest range around a line decides. */
function coverageOf(dir: string): Record<string, FileCoverage> {
  const found: Record<string, FileCoverage> = {};
  const folder = join(dir, COVERAGE);
  const sources = filesIn(dir, 'src', '.js');
  for (const name of readdirSync(folder)) {
    const data = JSON.parse(readFileSync(join(folder, name), 'utf8')) as { result: V8Script[] };
    for (const script of data.result) {
      const file = sources.find((f) => pathToFileURL(join(dir, f)).href.toLowerCase() === script.url.toLowerCase());
      if (!file) continue;
      const text = readFileSync(join(dir, file), 'utf8');
      const ranges = script.functions.flatMap((f) => f.ranges);
      const covered: number[] = [];
      const missed: number[] = [];
      let offset = 0;
      text.split('\n').forEach((line, index) => {
        const at = offset + line.search(/\S/);
        offset += line.length + 1;
        if (!/^\s+[^\s}]/.test(line)) return; // only lines inside a function
        const around = ranges
          .filter((r) => r.startOffset <= at && at < r.endOffset)
          .sort((a, b) => a.endOffset - a.startOffset - (b.endOffset - b.startOffset));
        (around[0]?.count ? covered : missed).push(index + 1);
      });
      found[file] = { covered, missed };
    }
  }
  return found;
}

export const stubRunner: TestRunnerPlugin = {
  runner: 'jest',
  async run(session, request = {}) {
    const files = request.files ?? filesIn(session.dir, 'test', '.test.js');
    rmSync(join(session.dir, COVERAGE), { recursive: true, force: true });
    const result = await session.run({
      command: session.node,
      args: [shim, RESULT, ...files],
      env: request.coverage ? { NODE_V8_COVERAGE: COVERAGE } : undefined,
      timeoutSeconds: request.timeoutSeconds,
      outputs: [RESULT],
    });
    const output = result.stdout + result.stderr;
    const empty = { tests: [], loadErrors: [], output };
    if (result.timedOut) return { status: 'timeout', ...empty };
    if (!existsSync(join(session.dir, RESULT))) return { status: 'crashed', ...empty };
    const data = JSON.parse(readFileSync(join(session.dir, RESULT), 'utf8')) as Pick<
      TestRunReport,
      'tests' | 'loadErrors'
    >;
    const coverage = request.coverage ? coverageOf(session.dir) : undefined;
    return { status: 'completed', ...data, coverage, output };
  },
};

const SWAPS: [string, string][] = [
  [' >= ', ' > '],
  [' <= ', ' < '],
  [' === ', ' !== '],
  [' > ', ' >= '],
  [' < ', ' <= '],
  [' * ', ' / '],
  [' + ', ' - '],
  [' - ', ' + '],
  [' || ', ' && '],
];

function functionsIn(dir: string, file: string): SourceFunction[] {
  const source = lines(join(dir, file));
  return source.flatMap((line, index) => {
    const name = /^function (\w+)\(/.exec(line)?.[1];
    if (!name) return [];
    const end = source.findIndex((other, i) => i > index && /^}/.test(other));
    return [{ file, name, startLine: index + 1, endLine: end + 1 }];
  });
}

export const stubLanguage: LanguagePlugin = {
  languages: ['javascript'],
  commentPrefix: '//',

  async detect(repository) {
    const manifest = join(repository, 'package.json');
    if (!existsSync(manifest)) return [];
    const { devDependencies = {} } = JSON.parse(readFileSync(manifest, 'utf8')) as {
      devDependencies?: Record<string, string>;
    };
    if (!('jest' in devDependencies)) return [];
    return [{ path: '.', language: 'javascript', test_runner: 'jest' } satisfies Project];
  },

  async functions(dir, files) {
    return files.flatMap((file) => functionsIn(dir, file));
  },

  async context(dir, target) {
    const imports = [...readFileSync(join(dir, target.file), 'utf8').matchAll(/require\('(\.[^']+)'\)/g)].map(
      (match) => posix.join(dirname(target.file), `${match[1]!}.js`),
    );
    const name = posix.basename(target.file, '.js');
    const tests = filesIn(dir, 'test', '.js').filter((file) =>
      readFileSync(join(dir, file), 'utf8').includes(`/src/${name}'`),
    );
    return [...imports, ...tests];
  },

  async testFile(dir, sourceFile) {
    const name = posix.basename(sourceFile, '.js');
    for (let n = 1; ; n++) {
      const file = `test/${name}.evidry${n === 1 ? '' : `-${n}`}.test.js`;
      if (!existsSync(join(dir, file))) return file;
    }
  },

  async plantBugs(session, runner, { functions, testFiles, limitPerFunction }) {
    const files: Record<string, { mutants: Mutant[] }> = {};
    const clean = await runner.run(session, { files: testFiles, coverage: true });
    for (const target of functions) {
      const path = join(session.dir, target.file);
      const original = readFileSync(path, 'utf8');
      const source = original.split('\n');
      const planted: Omit<Mutant, 'status'>[] = [];
      for (let line = target.startLine; line < target.endLine; line++) {
        for (const [from, to] of SWAPS) {
          const column = source[line - 1]!.indexOf(from);
          if (column < 0) continue;
          planted.push({
            id: `${target.file}:${line}:${column}:${to.trim()}`,
            mutatorName: 'OperatorSwap',
            replacement: to.trim(),
            location: { start: { line, column: column + 2 }, end: { line, column: column + from.length } },
          });
        }
      }
      for (const bug of planted.slice(0, limitPerFunction)) {
        const { line, column } = bug.location.start;
        const length = bug.location.end.column - column;
        const changed = [...source];
        const text = changed[line - 1]!;
        changed[line - 1] = text.slice(0, column - 1) + bug.replacement + text.slice(column - 1 + length);
        let report: TestRunReport;
        try {
          writeFileSync(path, changed.join('\n'));
          report = await runner.run(session, { files: testFiles, timeoutSeconds: 10 });
        } finally {
          writeFileSync(path, original);
        }
        const killedBy = report.tests.filter((test) => test.outcome === 'failed').map((test) => test.id);
        const covered = clean.coverage?.[target.file]?.covered.includes(line);
        const status: Mutant['status'] =
          report.status === 'timeout'
            ? 'Timeout'
            : report.status === 'crashed'
              ? 'RuntimeError'
              : report.loadErrors.length
                ? 'CompileError'
                : killedBy.length
                  ? 'Killed'
                  : covered
                    ? 'Survived'
                    : 'NoCoverage';
        (files[target.file] ??= { mutants: [] }).mutants.push({
          ...bug,
          status,
          killedBy: status === 'Killed' ? killedBy : [],
        });
      }
    }
    return { files };
  },
};
