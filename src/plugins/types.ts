// The boundary between the core and the plugins (spec section 13). Plugins report facts;
// the core decides what they mean. All plugins are built in and this boundary is internal.
//
// File paths are relative to the project folder and use forward slashes.
import type { Settings } from '../settings.js';
import type { Session } from './session.js';

export type Project = Settings['projects'][number];

export type TestOutcome =
  | 'passed'
  /** The test body failed: an assertion, or an exception from the code under test. */
  | 'failed'
  /** Setting up or tearing down failed, so the test says nothing about the code. */
  | 'error'
  /** This one test ran over the runner's own time limit; that is not a caught bug. */
  | 'timeout'
  | 'skipped';

export interface TestResult {
  /** The same from run to run, and unique within the project. */
  id: string;
  file: string;
  name: string;
  outcome: TestOutcome;
  failure?: {
    message: string;
    /** True when an expectation did not hold, rather than something else being thrown. */
    assertion: boolean;
  };
}

export interface FileCoverage {
  /** Line numbers, from 1, that can run and did. */
  covered: number[];
  /** Line numbers that can run and did not. */
  missed: number[];
}

export interface TestRunReport {
  /**
   * completed: every test file was run or reported as not loading.
   * timeout, crashed: the run as a whole gave no result, so `tests` is empty.
   */
  status: 'completed' | 'timeout' | 'crashed';
  tests: TestResult[];
  /** Test files that could not be loaded: syntax errors and missing imports. */
  loadErrors: { file: string; message: string }[];
  /** Present when coverage was asked for, keyed by source file. */
  coverage?: Record<string, FileCoverage>;
  /** What the runner printed, for showing to the user. */
  output: string;
}

export interface TestRunRequest {
  /** Test files to run. All of the project's tests when left out. */
  files?: string[];
  coverage?: boolean;
  timeoutSeconds?: number;
  /**
   * Python only: folders, relative to the project, that go first on the import path, so that
   * tests import the code in the copy and not an installed copy of it.
   */
  importFirst?: string[];
}

export interface TestRunnerPlugin {
  runner: Project['test_runner'];
  /** Runs tests in the session's copy, only through its safe runner. */
  run(session: Session, request?: TestRunRequest): Promise<TestRunReport>;
}

export interface SourceFunction {
  file: string;
  /** Unique within the file, such as `price` or `Cart.add`. */
  name: string;
  startLine: number;
  endLine: number;
}

// A subset of the StrykerJS report format (mutation-testing-report-schema).
export type MutantStatus =
  | 'Killed'
  | 'Survived'
  | 'NoCoverage'
  | 'Timeout'
  | 'CompileError'
  | 'RuntimeError'
  | 'Ignored';

export interface Mutant {
  id: string;
  mutatorName: string;
  replacement: string;
  location: { start: { line: number; column: number }; end: { line: number; column: number } };
  status: MutantStatus;
  /** Ids of the tests that ran the changed code, and of those that failed because of it. */
  coveredBy?: string[];
  killedBy?: string[];
}

export interface MutationReport {
  files: Record<string, { mutants: Mutant[] }>;
}

export interface PlantRequest {
  functions: SourceFunction[];
  /** The tests that are asked whether they notice each bug. */
  testFiles: string[];
  /** Tests in those files known to fail or to be flaky, by file and name: they say nothing. */
  skip?: { file: string; name: string }[];
  limitPerFunction: number;
  /** For the whole run, which can take long. */
  timeoutSeconds?: number;
}

export interface LanguagePlugin {
  languages: Project['language'][];
  /** How a comment starts, for the `evidry:` markers in test files. */
  commentPrefix: '//' | '#';
  /** Projects of these languages found in a repository. */
  detect(repository: string): Promise<Project[]>;
  /** The testable functions in the given source files. */
  functions(projectDir: string, files: string[]): Promise<SourceFunction[]>;
  /** Files closely related to a function: what it imports, and tests that use it. */
  context(projectDir: string, target: SourceFunction): Promise<string[]>;
  /** Where Evidry's tests for a source file go: a new file that does not exist yet. */
  testFile(projectDir: string, sourceFile: string): Promise<string>;
  /** Plants bugs one at a time in the session's copy and restores it afterwards. */
  plantBugs(session: Session, runner: TestRunnerPlugin, request: PlantRequest): Promise<MutationReport>;
}
