// The built-in plugins for a project (spec section 13). All plugins are built in.
import { javascriptLanguage } from './javascript/index.js';
import { jestRunner } from './jest/index.js';
import { pytestRunner } from './pytest/index.js';
import { pythonLanguage } from './python/index.js';
import type { LanguagePlugin, Project, TestRunnerPlugin } from './types.js';
import { vitestRunner } from './vitest/index.js';

export interface ProjectPlugins {
  language: LanguagePlugin;
  runner: TestRunnerPlugin;
}

export function pluginsFor(project: Project): ProjectPlugins {
  const language = project.language === 'python' ? pythonLanguage : javascriptLanguage;
  const runner = { vitest: vitestRunner, jest: jestRunner, pytest: pytestRunner }[project.test_runner];
  return { language, runner };
}
