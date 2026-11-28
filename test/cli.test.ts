import { describe, expect, it } from 'vitest';
import { run } from '../src/cli.js';

function call(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('evidry', () => {
  it('shows help when given nothing', () => {
    const result = call();
    expect(result.code).toBe(0);
    expect(result.out).toContain('Usage: evidry');
  });

  it('shows the version', () => {
    expect(call('--version')).toEqual({ code: 0, out: '0.0.0', err: '' });
  });

  it.each(['nonsense', '--nonsense'])('exits 2 on %s', (arg) => {
    const result = call(arg);
    expect(result.code).toBe(2);
    expect(result.err).toContain(arg);
  });
});
