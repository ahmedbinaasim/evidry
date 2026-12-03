import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RunLog, newRunId, type LogEntry } from '../../src/model/log.js';
import { folder } from '../runner/helpers.js';

const entry = (prompt: string): LogEntry => ({
  time: '2026-12-03T10:00:00.000Z', purpose: 'rules', model: 'claude-haiku-5-5', provider: 'anthropic',
  system: 'You write rules.', prompt, maxOutputTokens: 1000, attempt: 1, redactions: {}, outcome: 'reply', reply: 'ok',
});

const logs = (root: string) => readdirSync(join(root, 'evidry', 'local', 'requests')).sort();

describe('logging requests', () => {
  it('writes each request exactly, one per line, for the run', () => {
    const root = folder();
    const log = new RunLog(root, 'run-1', 20);
    log.append(entry('first'));
    log.append(entry('second\nwith "quotes"'));
    const lines = readFileSync(log.path, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as LogEntry);
    expect(lines.map((l) => l.prompt)).toEqual(['first', 'second\nwith "quotes"']);
    expect(lines[0]).toMatchObject({ purpose: 'rules', model: 'claude-haiku-5-5', maxOutputTokens: 1000 });
  });

  it('keeps only the latest runs', () => {
    const root = folder();
    for (const id of ['run-1', 'run-2', 'run-3', 'run-4']) new RunLog(root, id, 3).append(entry(id));
    expect(logs(root)).toEqual(['run-2.jsonl', 'run-3.jsonl', 'run-4.jsonl']);
  });

  it('never removes the log of the run that is writing', () => {
    const root = folder();
    new RunLog(root, 'run-9', 1).append(entry('later'));
    new RunLog(root, 'run-1', 1).append(entry('earlier name, newer run'));
    expect(logs(root)).toContain('run-1.jsonl');
  });

  it('keeps nothing at all when keep_logs is 0', () => {
    const root = folder();
    new RunLog(root, 'run-1', 0).append(entry('x'));
    expect(existsSync(join(root, 'evidry', 'local', 'requests'))).toBe(false);
  });

  it('names runs so that they sort in the order they happened', () => {
    const first = newRunId(new Date('2026-12-03T10:00:00Z'));
    const later = newRunId(new Date('2026-12-03T10:00:01Z'));
    expect(first < later).toBe(true);
    expect(first).toMatch(/^[\w-]+$/);
  });
});
