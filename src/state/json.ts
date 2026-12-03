// A JSON reader that also notices a key written twice, which `JSON.parse` silently accepts. A
// merge of two branches that both added the same entry can leave exactly that behind.

export class JsonProblem extends Error {
  override name = 'JsonProblem';
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
// eslint-disable-next-line no-control-regex -- JSON forbids raw control characters in strings
const STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;

export interface Scanned {
  value: unknown;
  /** Paths of keys that appear twice in one object. */
  duplicates: string[];
}

export function scanJson(text: string): Scanned {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const duplicates: string[] = [];

  const fail = (message: string): never => {
    const line = text.slice(0, i).split('\n').length;
    throw new JsonProblem(`${message} (line ${line})`);
  };
  const space = () => {
    while (i < text.length && ' \t\r\n'.includes(text[i]!)) i++;
  };
  const sticky = (pattern: RegExp, what: string): string => {
    pattern.lastIndex = i;
    const match = pattern.exec(text);
    if (!match) return fail(`expected ${what}`);
    i += match[0].length;
    return match[0];
  };
  const string = () => JSON.parse(sticky(STRING, 'a string')) as string;

  const value = (path: string): unknown => {
    space();
    const c = text[i];
    if (c === '{') {
      i++;
      const entries = new Map<string, unknown>();
      space();
      if (text[i] === '}') {
        i++;
        return {};
      }
      for (;;) {
        space();
        const key = string();
        space();
        if (text[i] !== ':') fail('expected ":"');
        i++;
        const item = value(path ? `${path}.${key}` : key);
        if (entries.has(key)) duplicates.push(path ? `${path}.${key}` : key);
        entries.set(key, item);
        space();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return Object.fromEntries(entries);
        }
        return fail('expected "," or "}"');
      }
    }
    if (c === '[') {
      i++;
      const items: unknown[] = [];
      space();
      if (text[i] === ']') {
        i++;
        return items;
      }
      for (;;) {
        items.push(value(`${path}[${items.length}]`));
        space();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return items;
        }
        return fail('expected "," or "]"');
      }
    }
    if (c === '"') return string();
    return JSON.parse(sticky(NUMBER, 'a value'));
  };

  const result = value('');
  space();
  if (i < text.length) fail('text after the end of the JSON');
  return { value: result, duplicates };
}
