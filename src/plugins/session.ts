// What a plugin is given to work with: one project in a temporary copy, and the safe runner.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Runner, RunResult, TestRun, Workspace } from '../runner/index.js';
import type { Project } from './types.js';

export interface Session {
  project: Project;
  /** The project folder inside the copy. Plugins read and change files here, nowhere else. */
  dir: string;
  /** The whole copy. */
  root: string;
  /** True when tests run in a container, whose installed packages are not in the copy. */
  contained: boolean;
  /** The Node executable to give the runner. */
  node: string;
  /** The Python interpreter to give the runner, for Python projects. */
  python?: string;
  /** Runs a command in the project folder, with the safe runner's protections. */
  run(test: Omit<TestRun, 'cwd'>): Promise<RunResult>;
}

/**
 * Without a container: the interpreter named in EVIDRY_PYTHON, or else the project's own
 * virtual environment if it has one, or else Python on the path.
 */
export function findPython(repository: string, projectPath: string): string {
  if (process.env.EVIDRY_PYTHON) return process.env.EVIDRY_PYTHON;
  const inside = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  for (const folder of [resolve(repository, projectPath), resolve(repository)]) {
    for (const name of ['.venv', 'venv']) {
      const python = join(folder, name, ...inside);
      if (existsSync(python)) return python;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

export function createSession(
  repository: string,
  runner: Runner,
  copy: Workspace,
  project: Project,
  /** A particular interpreter, instead of looking for one. */
  interpreter?: string,
): Session {
  const contained = runner.isolation === 'container';
  let python: string | undefined;
  if (project.language === 'python') {
    // In a user's own image there is no list of interpreters, so it must be on the path.
    python =
      interpreter ??
      (contained ? (runner.python[project.path] ?? 'python') : findPython(repository, project.path));
  }
  const within = (path: string) => join(project.path, path).replaceAll('\\', '/');
  return {
    project,
    dir: resolve(copy.dir, project.path),
    root: copy.dir,
    contained,
    node: contained ? 'node' : process.execPath,
    python,
    run: (test) =>
      runner.run(copy, { ...test, cwd: project.path, outputs: test.outputs?.map(within) }),
  };
}
