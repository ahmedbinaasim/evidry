// Planting bugs in Python (spec section 7, ADR 0002): Evidry's own planter lists the bugs, then
// each is tried against the tests in the copy, one at a time, and the copy is restored.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunnerError } from '../../runner/errors.js';
import type { Session } from '../session.js';
import type { Mutant, MutationReport, PlantRequest, TestRunnerPlugin } from '../types.js';

const FOLDER = '.evidry-plant';

interface Planned {
  id: string;
  file: string;
  kind: string;
  line: number;
  endLine: number;
  column: number;
  endColumn: number;
  after: string;
  mutant: string;
}

/**
 * The folder that makes a file importable: above its outermost package. Putting it first on
 * the import path makes tests use this copy even if the project is also installed (T04).
 */
export function importRoot(projectDir: string, file: string): string {
  let folder = posix.dirname(file);
  while (folder !== '.' && existsSync(join(projectDir, folder, '__init__.py'))) folder = posix.dirname(folder);
  return folder;
}

export async function plantInPython(
  session: Session,
  runner: TestRunnerPlugin,
  request: PlantRequest,
): Promise<MutationReport> {
  if (request.functions.length === 0) return { files: {} };

  const byFile = new Map<string, { startLine: number }[]>();
  for (const { file, startLine } of request.functions) byFile.set(file, [...(byFile.get(file) ?? []), { startLine }]);
  const importFirst = [...new Set([...byFile.keys()].map((file) => importRoot(session.dir, file)))];

  // What the tests do now. A test that does not pass now cannot show that a bug was noticed.
  const began = performance.now();
  const baseline = await runner.run(session, { files: request.testFiles, coverage: true, importFirst });
  const seconds = (performance.now() - began) / 1000;
  if (baseline.status !== 'completed' || baseline.loadErrors.length) {
    const why = baseline.loadErrors[0]?.message ?? `the run ended with status ${baseline.status}`;
    throw new RunnerError(`Bugs cannot be planted: the tests do not run. ${why.slice(0, 500)}`);
  }
  const passing = new Set(baseline.tests.filter((test) => test.outcome === 'passed').map((test) => test.id));

  // List the bugs, in the copy and through the safe runner, and fetch the changed files.
  const folder = join(session.dir, FOLDER);
  mkdirSync(folder, { recursive: true });
  const runtime = fileURLToPath(new URL('../../../runtime/python/evidry_plant.py', import.meta.url));
  copyFileSync(runtime, join(folder, 'evidry_plant.py'));
  writeFileSync(
    join(folder, 'request.json'),
    JSON.stringify({ out: `${FOLDER}/out`, limit: request.limitPerFunction, files: Object.fromEntries(byFile) }),
  );
  const listed = await session.run({
    command: session.python!,
    args: [`${FOLDER}/evidry_plant.py`, `${FOLDER}/request.json`],
    env: { PYTHONUTF8: '1' },
    outputs: [`${FOLDER}/out`],
  });
  const list = join(folder, 'out', 'mutants.json');
  if (!existsSync(list)) {
    throw new RunnerError(`Python could not plan the bugs: ${(listed.stdout + listed.stderr).slice(-800)}`);
  }
  const planned = (JSON.parse(readFileSync(list, 'utf8')) as { mutants: Planned[] }).mutants;

  // A bug that makes tests loop for ever costs a whole time limit, so keep it short.
  const limit = Math.min(60, Math.max(10, Math.ceil(seconds * 5)));
  const files: MutationReport['files'] = {};
  try {
    for (const bug of planned) {
      const target = join(session.dir, bug.file);
      const covered = baseline.coverage?.[bug.file]?.covered ?? [];
      const ran = covered.some((line) => line >= bug.line && line <= bug.endLine);

      let status: Mutant['status'] = 'NoCoverage';
      let killedBy: string[] = [];
      if (ran) {
        const original = readFileSync(target);
        try {
          copyFileSync(join(folder, 'out', bug.mutant), target);
          const report = await runner.run(session, { files: request.testFiles, timeoutSeconds: limit, importFirst });
          killedBy = report.tests
            .filter((test) => test.outcome === 'failed' && passing.has(test.id))
            .map((test) => test.id);
          // Only a test that fails because behaviour changed counts: not a timeout, a crash, or
          // a file that no longer loads (T04).
          status =
            report.status === 'timeout'
              ? 'Timeout'
              : report.status === 'crashed'
                ? 'RuntimeError'
                : report.loadErrors.length
                  ? 'CompileError'
                  : killedBy.length
                    ? 'Killed'
                    : 'Survived';
        } finally {
          writeFileSync(target, original);
        }
      }
      (files[bug.file] ??= { mutants: [] }).mutants.push({
        id: bug.id,
        mutatorName: bug.kind,
        replacement: bug.after,
        location: {
          start: { line: bug.line, column: bug.column },
          end: { line: bug.endLine, column: bug.endColumn },
        },
        status,
        coveredBy: [],
        killedBy: status === 'Killed' ? killedBy : [],
      });
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return { files };
}
