// The `evidry:` markers that tests carry (spec section 4): the rules a test is for, or that it
// only records what the code does now. A person can add them by hand.
//
//   // evidry: CHK-1            JavaScript and TypeScript
//   # evidry: CHK-1, CHK-2      Python
//   // evidry: records current behaviour
import { isId } from './ids.js';
import { type Doc, insertLines, parseDoc, printDoc } from './markdown.js';

export type CommentPrefix = '//' | '#';

export const RECORDS = 'records current behaviour';

export type MarkerContent = { rules: string[] } | { records: true };

export interface Marker {
  /** Line of the marker, from 0. */
  line: number;
  content: MarkerContent;
  /** The test it belongs to: the next one declared below it. */
  test?: { line: number; name: string };
}

export interface Markers {
  markers: Marker[];
  /** Markers that say nothing Evidry knows. */
  problems: string[];
}

const COMMENT = (prefix: CommentPrefix) =>
  new RegExp(`^\\s*${prefix === '//' ? '//' : '#'}\\s*evidry\\s*:\\s*(.*?)\\s*$`, 'i');

/** `it('name', ...)`, `test.only("name", ...)`, `it.each(...)('name', ...)` and so on. */
const JS_TEST = /^\s*(?:it|test)(?:\.\w+)*(?:\([^)]*\))?\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/;
const PYTHON_TEST = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/;

function testOn(line: string, prefix: CommentPrefix): string | undefined {
  return prefix === '//' ? JS_TEST.exec(line)?.[2] : PYTHON_TEST.exec(line)?.[1];
}

export function readMarkers(text: string, prefix: CommentPrefix): Markers {
  const doc = parseDoc(text);
  const comment = COMMENT(prefix);
  const markers: Marker[] = [];
  const problems: string[] = [];

  doc.lines.forEach((line, at) => {
    const match = comment.exec(line);
    if (!match) return;
    const payload = match[1]!;
    let content: MarkerContent;
    if (payload.toLowerCase() === RECORDS) {
      content = { records: true };
    } else {
      const rules = payload.split(/[,\s]+/).filter(Boolean);
      if (rules.length === 0 || !rules.every(isId)) {
        problems.push(`line ${at + 1}: "${payload}" is not rule IDs or "${RECORDS}"`);
        return;
      }
      content = { rules };
    }
    // Skip over decorators, other comments and blank lines to the test.
    let marker: Marker = { line: at, content };
    for (let next = at + 1; next < doc.lines.length; next++) {
      const name = testOn(doc.lines[next]!, prefix);
      if (name !== undefined) {
        marker = { ...marker, test: { line: next, name } };
        break;
      }
      if (!/^\s*($|@|\/\/|#|\*|\/\*)/.test(doc.lines[next]!)) break;
    }
    markers.push(marker);
  });
  return { markers, problems };
}

export function markerLine(content: MarkerContent, prefix: CommentPrefix, indent = ''): string {
  const payload = 'records' in content ? RECORDS : content.rules.join(', ');
  if (!('records' in content) && !(content.rules.length > 0 && content.rules.every(isId))) {
    throw new Error('A marker needs rule IDs.');
  }
  return `${indent}${prefix} evidry: ${payload}`;
}

/** Writes a marker on the line above a line of a test file, with the same indentation. */
export function addMarker(text: string, at: number, content: MarkerContent, prefix: CommentPrefix): string {
  const doc: Doc = parseDoc(text);
  if (at < 0 || at >= doc.lines.length) throw new Error(`There is no line ${at + 1}.`);
  const indent = /^\s*/.exec(doc.lines[at]!)![0];
  insertLines(doc, at, [markerLine(content, prefix, indent)]);
  return printDoc(doc);
}

