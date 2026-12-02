// Starting programs on Windows without a shell: finding the program and quoting its arguments.
import { existsSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * Quotes one argument the way Windows programs read a command line, so that it arrives
 * unchanged whatever it holds: spaces, quotes, backslashes, or nothing at all.
 */
export function quoteArgument(argument: string): string {
  if (argument !== '' && !/[\s"]/.test(argument)) return argument;
  let quoted = '"';
  let backslashes = 0;
  for (const character of argument) {
    if (character === '\\') {
      backslashes++;
    } else if (character === '"') {
      // Backslashes before a quote are doubled, and the quote itself is escaped.
      quoted += `${'\\'.repeat(backslashes * 2 + 1)}"`;
      backslashes = 0;
    } else {
      quoted += '\\'.repeat(backslashes) + character;
      backslashes = 0;
    }
  }
  // Backslashes before the closing quote would escape it, so they are doubled too.
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`;
}

export const quoteArguments = (args: string[]) => args.map(quoteArgument).join(' ');

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/**
 * The program to start, from the folders of PATH only. Windows would look in the current
 * folder first, where the project could hold a program of the same name.
 */
export function findExecutable(command: string, env: Record<string, string>): string | undefined {
  if (isAbsolute(command) || /[\\/]/.test(command)) return isFile(command) ? command : undefined;
  const extensions = (env.PATHEXT ?? env.Pathext ?? '.COM;.EXE').split(';').filter(Boolean);
  const hasExtension = /\.[^\\/.]+$/.test(command);
  const folders = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  for (const folder of folders) {
    for (const extension of hasExtension ? ['', ...extensions] : extensions) {
      const path = join(folder, command + extension);
      if (isFile(path)) return path;
    }
  }
  return undefined;
}

/** Batch files go through the command shell, which reads arguments its own way. */
export const isBatchFile = (path: string) => /\.(cmd|bat)$/i.test(path);
