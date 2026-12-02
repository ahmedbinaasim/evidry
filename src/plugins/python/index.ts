// The Python language plugin.
import type { LanguagePlugin, SourceFunction } from '../types.js';
import { plantInPython } from './plant.js';
import { findProjects, inspect } from './project.js';

export const pythonLanguage: LanguagePlugin = {
  languages: ['python'],
  commentPrefix: '#',

  async detect(repository) {
    return findProjects(repository);
  },

  async functions(projectDir, files) {
    return files.length === 0 ? [] : inspect<SourceFunction[]>(projectDir, 'functions', ...files);
  },

  async context(projectDir, target) {
    return inspect<string[]>(projectDir, 'context', target.file);
  },

  async testFile(projectDir, sourceFile) {
    return inspect<string>(projectDir, 'testfile', sourceFile);
  },

  plantBugs: plantInPython,
};
