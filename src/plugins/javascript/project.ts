// Finding projects, tests and where a new test file goes.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { Project, SourceFunction } from '../types.js';
import { importsOf, readProjectFile, resolveImport, SOURCE, TEST_FILE } from './parse.js';

const SKIP = new Set(['node_modules', '.git', '.claude', 'dist', 'build', 'coverage', '.stryker-tmp', 'out']);

/** Files below a folder, as paths with forward slashes, in a stable order. */
export function filesBelow(root: string, folder = '', depth = 6): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name) && !entry.name.startsWith('.evidry') && depth > 0) {
        found.push(...filesBelow(root, path, depth - 1));
      }
    } else if (entry.isFile()) {
      found.push(path);
    }
  }
  return found;
}

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  jest?: unknown;
}

function runnerOf(manifest: Manifest): Project['test_runner'] | undefined {
  const names = { ...manifest.dependencies, ...manifest.devDependencies };
  if ('vitest' in names) return 'vitest';
  if ('jest' in names || manifest.jest) return 'jest';
  return undefined;
}

/** TypeScript when the project holds .ts sources or a tsconfig, otherwise JavaScript. */
function languageOf(dir: string, manifest: Manifest): Project['language'] {
  if (existsSync(join(dir, 'tsconfig.json')) || 'typescript' in { ...manifest.devDependencies, ...manifest.dependencies }) {
    return 'typescript';
  }
  const files = filesBelow(dir, '', 3);
  return files.some((f) => /\.[cm]?tsx?$/.test(f) && !f.endsWith('.d.ts')) ? 'typescript' : 'javascript';
}

/** A manifest that cannot be read, such as a broken one kept as test data, is no project. */
function readManifest(path: string): Manifest | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as Manifest;
  } catch {
    return undefined;
  }
}

/** Every folder with a package.json that names a supported test runner. */
export function findProjects(repository: string): Project[] {
  const found: Project[] = [];
  const walk = (folder: string, depth: number) => {
    const dir = join(repository, folder);
    const manifestPath = join(dir, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = readManifest(manifestPath);
      const runner = manifest && runnerOf(manifest);
      if (manifest && runner) {
        found.push({ path: folder || '.', language: languageOf(dir, manifest), test_runner: runner });
      }
    }
    if (depth === 0) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && !SKIP.has(entry.name) && !entry.name.startsWith('.')) {
        walk(folder ? `${folder}/${entry.name}` : entry.name, depth - 1);
      }
    }
  };
  walk('', 4);
  return found;
}

/** Test files of the project that import the given source file. */
export function testsUsing(projectDir: string, sourceFile: string): string[] {
  return filesBelow(projectDir)
    .filter((file) => TEST_FILE.test(file))
    .filter((file) =>
      importsOf(file, readProjectFile(projectDir, file)).some(
        (specifier) => resolveImport(projectDir, file, specifier) === sourceFile,
      ),
    );
}

/** The files a function imports from the rest of the project. */
export function importedBy(projectDir: string, target: SourceFunction): string[] {
  const text = readProjectFile(projectDir, target.file);
  return importsOf(target.file, text)
    .map((specifier) => resolveImport(projectDir, target.file, specifier))
    .filter((file): file is string => file !== undefined && SOURCE.test(file));
}

/** A new file beside the tests of the module, or where the project keeps tests, or beside it. */
export function newTestFile(projectDir: string, sourceFile: string): string {
  const existing = testsUsing(projectDir, sourceFile);
  const files = filesBelow(projectDir);
  const tests = files.filter((file) => TEST_FILE.test(file));
  const folder = existing[0]
    ? posix.dirname(existing[0])
    : tests[0] && !posix.dirname(sourceFile).startsWith(posix.dirname(tests[0]))
      ? posix.dirname(tests[0])
      : posix.dirname(sourceFile);

  // A .tsx source gets a .ts test: a test holds no JSX.
  const extension = /\.[cm]?[jt]sx?$/.exec(sourceFile)![0].replace(/x$/, '');
  const name = posix.basename(sourceFile).replace(/\.[cm]?[jt]sx?$/, '');
  for (let n = 1; ; n++) {
    const file = posix.join(folder, `${name}.evidry${n === 1 ? '' : `-${n}`}.test${extension}`);
    if (!existsSync(join(projectDir, file))) return posix.normalize(file);
  }
}
