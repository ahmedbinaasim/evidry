// Files that people edit by hand (spec section 4). A file is kept as its lines, each with the
// line ending it came with, so that an unchanged file prints back exactly as it was read, and a
// change touches only the lines it means to.

export interface Doc {
  /** The text of each line, without its ending. */
  lines: string[];
  /** The ending after each line: "\n", "\r\n", or "" for a last line that has none. */
  ends: string[];
}

export function parseDoc(text: string): Doc {
  const lines: string[] = [];
  const ends: string[] = [];
  const pattern = /\r\n|\n/g;
  let from = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    lines.push(text.slice(from, match.index));
    ends.push(match[0]);
    from = match.index + match[0].length;
  }
  // The text after the last ending; empty when the file ends with one.
  if (from < text.length || text === '') {
    lines.push(text.slice(from));
    ends.push('');
  }
  return { lines, ends };
}

export const copyDoc = (doc: Doc): Doc => ({ lines: [...doc.lines], ends: [...doc.ends] });

export function printDoc({ lines, ends }: Doc): string {
  return lines.map((line, i) => line + ends[i]).join('');
}

/** The ending to use for new lines: the one the file mostly uses, "\n" if it has none. */
export function dominantEnd({ ends }: Doc): string {
  const crlf = ends.filter((end) => end === '\r\n').length;
  const lf = ends.filter((end) => end === '\n').length;
  return crlf > lf ? '\r\n' : '\n';
}

/**
 * Inserts lines before position `at`. Wherever the line before `at` had no ending (the last
 * line of the file), it gets one, so the new lines start on a line of their own.
 */
export function insertLines(doc: Doc, at: number, added: string[]): void {
  if (added.length === 0) return;
  const end = dominantEnd(doc);
  const atEnd = at >= doc.lines.length;
  // How the file ends, which stays so: a file with no final line ending keeps having none.
  const finalEnd = doc.ends[doc.ends.length - 1] ?? '';
  if (at > 0 && doc.ends[at - 1] === '') doc.ends[at - 1] = end;
  doc.lines.splice(at, 0, ...added);
  doc.ends.splice(at, 0, ...added.map(() => end));
  if (atEnd) doc.ends[doc.ends.length - 1] = finalEnd;
}

export function replaceLine(doc: Doc, at: number, text: string): void {
  doc.lines[at] = text;
}

/** Line numbers, from 0, that start a fenced code block's content: such lines are never headings. */
export function fencedLines(doc: Doc): Set<number> {
  const inside = new Set<number>();
  let fence: string | undefined;
  doc.lines.forEach((line, i) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === undefined && marker) {
      fence = marker[0]!.repeat(marker.length);
      inside.add(i);
    } else if (fence !== undefined) {
      inside.add(i);
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && /^\s{0,3}[`~]+\s*$/.test(line)) {
        fence = undefined;
      }
    }
  });
  return inside;
}

export interface Section {
  /** Line of the "## " heading. */
  start: number;
  /** One after the last line of the section: the next heading, or the end of the file. */
  end: number;
}

/** The sections that start with a "## " heading, outside code blocks. */
export function sections(doc: Doc): Section[] {
  const fenced = fencedLines(doc);
  const starts = doc.lines.flatMap((line, i) => (!fenced.has(i) && /^##(?!#)\s/.test(line.replace(/^\uFEFF/, '')) ? [i] : []));
  return starts.map((start, n) => ({ start, end: starts[n + 1] ?? doc.lines.length }));
}

/** Lines that a merge leaves behind when two edits clash. */
export function conflictMarkers(doc: Doc): number[] {
  return doc.lines.flatMap((line, i) => (/^(<{7}|={7}|>{7})(\s|$)/.test(line) ? [i] : []));
}

/** Position after the last line of a section that has text, so blank lines at its end stay put. */
export function endOfContent(doc: Doc, section: Section): number {
  let at = section.end;
  while (at > section.start + 1 && doc.lines[at - 1]!.trim() === '') at--;
  return at;
}
