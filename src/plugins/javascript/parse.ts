// Reading TypeScript and JavaScript source: its functions and what it imports.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parse } from '@babel/parser';
import type * as t from '@babel/types';
import type { SourceFunction } from '../types.js';

export const SOURCE = /\.[cm]?[jt]sx?$/;
export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

export function parseSource(path: string, text: string): t.File {
  const typescript = /\.[cm]?tsx?$/.test(path);
  try {
    return parse(text, {
      sourceType: 'unambiguous',
      // Plain JavaScript may hold JSX; TypeScript only does in .tsx files.
      plugins: typescript ? ['typescript', ...(path.endsWith('x') ? (['jsx'] as const) : [])] : ['jsx'],
    });
  } catch (error) {
    throw new Error(`${path} cannot be read: ${(error as Error).message}`, { cause: error });
  }
}

/** True when the code builds JSX: a component, which `unit` does not test (spec section 2). */
function buildsJsx(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(buildsJsx);
  if (!node || typeof node !== 'object') return false;
  const { type } = node as { type?: string };
  if (type === 'JSXElement' || type === 'JSXFragment') return true;
  return Object.entries(node).some(([key, value]) => key !== 'loc' && buildsJsx(value));
}

type Body = t.Statement | t.ModuleDeclaration | t.Node;

const isFunction = (node: t.Node | null | undefined): node is t.FunctionExpression | t.ArrowFunctionExpression =>
  node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';

const keyName = (key: t.Node): string | undefined =>
  key.type === 'Identifier' ? key.name : key.type === 'StringLiteral' ? key.value : undefined;

/** The outermost functions and methods of a file, each with its first and last line. */
export function findFunctions(file: string, text: string): SourceFunction[] {
  const found: SourceFunction[] = [];
  const add = (name: string, node: t.Node, body: t.Node) => {
    if (!node.loc || buildsJsx(body)) return;
    found.push({ file, name, startLine: node.loc.start.line, endLine: node.loc.end.line });
  };

  const visit = (statement: Body) => {
    switch (statement.type) {
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration':
        if (statement.declaration) {
          // The export keyword belongs to the function's lines.
          visitDeclaration(statement.declaration, statement);
        }
        return;
      default:
        visitDeclaration(statement, statement);
    }
  };

  const visitDeclaration = (node: t.Node, outer: t.Node) => {
    switch (node.type) {
      case 'FunctionDeclaration':
        if (node.id && node.body) add(node.id.name, outer, node.body);
        return;
      case 'VariableDeclaration':
        for (const declaration of node.declarations) {
          if (declaration.id.type === 'Identifier' && isFunction(declaration.init)) {
            add(declaration.id.name, outer, declaration.init);
          }
        }
        return;
      case 'ClassDeclaration':
        for (const member of node.body.body) {
          if (member.type !== 'ClassMethod' || member.kind === 'get' || member.kind === 'set') continue;
          const name = member.kind === 'constructor' ? 'constructor' : keyName(member.key);
          if (name && node.id) add(`${node.id.name}.${name}`, member, member.body);
        }
        return;
      case 'ExpressionStatement': {
        // exports.name = function () {} and module.exports.name = () => {}
        const { expression } = node;
        if (expression.type !== 'AssignmentExpression' || !isFunction(expression.right)) return;
        const left = expression.left;
        if (left.type !== 'MemberExpression' || left.computed) return;
        const target = left.object.type === 'MemberExpression' ? left.object.property : left.object;
        const base = left.object.type === 'MemberExpression' ? left.object.object : left.object;
        const isExports =
          (target.type === 'Identifier' && target.name === 'exports' && left.object.type === 'Identifier') ||
          (base.type === 'Identifier' && base.name === 'module' && target.type === 'Identifier' && target.name === 'exports');
        const name = keyName(left.property);
        if (isExports && name) add(name, node, expression.right);
        return;
      }
      default:
    }
  };

  parseSource(file, text).program.body.forEach(visit);

  // Names are unique in a file; a second function of the same name is numbered.
  const seen = new Map<string, number>();
  for (const f of found) {
    const count = (seen.get(f.name) ?? 0) + 1;
    seen.set(f.name, count);
    if (count > 1) f.name = `${f.name}#${count}`;
  }
  return found;
}

/** What a file imports from other files of the project, as the written specifiers. */
export function importsOf(file: string, text: string): string[] {
  const found: string[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const n = node as t.Node;
    if (
      (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') &&
      n.source
    ) {
      found.push(n.source.value);
    } else if (
      n.type === 'CallExpression' &&
      n.callee.type === 'Identifier' &&
      n.callee.name === 'require' &&
      n.arguments[0]?.type === 'StringLiteral'
    ) {
      found.push(n.arguments[0].value);
    }
    for (const [key, value] of Object.entries(n)) if (key !== 'loc') walk(value);
  };
  walk(parseSource(file, text).program.body);
  return found.filter((specifier) => specifier.startsWith('.'));
}

const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** The project file a relative specifier means, as TypeScript and Node would find it. */
export function resolveImport(projectDir: string, from: string, specifier: string): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  // TypeScript sources are imported with the extension of the compiled file.
  const swapped = base.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
  const candidates = [base, swapped].flatMap((path) => [
    ...EXTENSIONS.map((extension) => path + extension),
    ...EXTENSIONS.slice(1).map((extension) => `${path}/index${extension}`),
  ]);
  return candidates.find((candidate) => {
    const full = join(projectDir, candidate);
    return !candidate.startsWith('..') && existsSync(full) && statSync(full).isFile();
  });
}

export function readProjectFile(projectDir: string, file: string): string {
  return readFileSync(join(projectDir, file), 'utf8');
}

