import { describe, expect, it } from 'vitest';
import { conflictMarkers, dominantEnd, endOfContent, insertLines, parseDoc, printDoc, sections } from '../../src/files/markdown.js';

describe('reading a file and printing it back', () => {
  it.each([
    ['nothing', ''],
    ['a blank line', '\n'],
    ['no final ending', 'a\nb'],
    ['a final ending', 'a\nb\n'],
    ['blank lines at the end', 'a\n\n\n'],
    ['windows endings', 'a\r\nb\r\n'],
    ['mixed endings', 'a\r\nb\nc\r\nd'],
    ['a lone carriage return', 'a\rb\nc'],
    ['a byte order mark', '\uFEFF# Title\n'],
    ['unicode', 'é€ ✓ 😀\n'],
    ['trailing spaces and tabs', 'a  \n\tb\t\n'],
  ])('is exact for %s', (_name, text) => {
    expect(printDoc(parseDoc(text))).toBe(text);
  });

  it('keeps the ending of each line', () => {
    const doc = parseDoc('a\r\nb\nc');
    expect(doc.lines).toEqual(['a', 'b', 'c']);
    expect(doc.ends).toEqual(['\r\n', '\n', '']);
    expect(dominantEnd(doc)).toBe('\n');
    expect(dominantEnd(parseDoc('a\r\nb\r\n'))).toBe('\r\n');
    expect(dominantEnd(parseDoc('a'))).toBe('\n');
  });
});

describe('adding lines', () => {
  const add = (text: string, at: number, ...lines: string[]) => {
    const doc = parseDoc(text);
    insertLines(doc, at, lines);
    return printDoc(doc);
  };

  it('adds in the middle with the file’s own endings', () => {
    expect(add('a\r\nb\r\n', 1, 'x')).toBe('a\r\nx\r\nb\r\n');
  });

  it('keeps a final ending, and a missing one', () => {
    expect(add('a\n', 1, 'x', 'y')).toBe('a\nx\ny\n');
    expect(add('a', 1, 'x')).toBe('a\nx');
    expect(add('a\r\nb', 2, 'x')).toBe('a\r\nb\r\nx');
  });

  it('does nothing when there is nothing to add', () => {
    expect(add('a\n', 1)).toBe('a\n');
  });
});

describe('finding sections', () => {
  it('starts one at each level-two heading, but not inside code blocks', () => {
    const doc = parseDoc(['# T', '', '## A', 'x', '```', '## not a heading', '```', '### deeper', '## B', 'y'].join('\n'));
    expect(sections(doc)).toEqual([
      { start: 2, end: 8 },
      { start: 8, end: 10 },
    ]);
  });

  it('sees a heading on the first line after a byte order mark', () => {
    expect(sections(parseDoc('\uFEFF## A\nx\n'))).toEqual([{ start: 0, end: 2 }]);
  });

  it('finds where the text of a section ends, before blank lines', () => {
    const doc = parseDoc('## A\nx\n\n\n## B\n');
    expect(endOfContent(doc, { start: 0, end: 4 })).toBe(2);
  });

  it('finds merge conflict markers', () => {
    const doc = parseDoc('a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> other\n== not one\n');
    expect(conflictMarkers(doc)).toEqual([1, 3, 5]);
  });
});
