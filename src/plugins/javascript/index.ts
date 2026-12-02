// The TypeScript and JavaScript language plugin.
import type { LanguagePlugin } from '../types.js';
import { findFunctions, readProjectFile } from './parse.js';
import { findProjects, importedBy, newTestFile, testsUsing } from './project.js';
import { plantWithStryker } from './stryker.js';

export const javascriptLanguage: LanguagePlugin = {
  languages: ['typescript', 'javascript'],
  commentPrefix: '//',

  async detect(repository) {
    return findProjects(repository);
  },

  async functions(projectDir, files) {
    return files.flatMap((file) => findFunctions(file, readProjectFile(projectDir, file)));
  },

  async context(projectDir, target) {
    return [...new Set([...importedBy(projectDir, target), ...testsUsing(projectDir, target.file)])].sort();
  },

  async testFile(projectDir, sourceFile) {
    return newTestFile(projectDir, sourceFile);
  },

  plantBugs: plantWithStryker,
};
