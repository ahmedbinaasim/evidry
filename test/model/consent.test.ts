import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ensureConsent, hasConsent, rememberConsent } from '../../src/model/consent.js';
import { ConsentError } from '../../src/model/types.js';
import { folder } from '../runner/helpers.js';

const target = { provider: 'anthropic', host: 'api.anthropic.com' };
const consentFile = (root: string) => join(root, 'evidry', 'local', 'consent.json');

describe('asking before code is sent', () => {
  it('stops when nobody can be asked, and says what to do', async () => {
    const root = folder();
    const stopped = ensureConsent({ repository: root, target });
    await expect(stopped).rejects.toThrow(ConsentError);
    await expect(stopped).rejects.toThrow(/anthropic \(api\.anthropic\.com\)/);
    await expect(stopped).rejects.toThrow(/--yes-send/);
    expect(existsSync(consentFile(root))).toBe(false);
  });

  it('names the provider and address when it asks, and remembers a yes', async () => {
    const root = folder();
    const questions: string[] = [];
    const ask = vi.fn(async (question: string) => (questions.push(question), true));
    expect(await ensureConsent({ repository: root, target, ask })).toBe('confirmed now');
    expect(ask).toHaveBeenCalledOnce();
    expect(questions[0]).toMatch(/anthropic \(api\.anthropic\.com\)/);
    expect(hasConsent(root, target)).toBe(true);
    // Asked once: the next run does not ask, and needs nobody to.
    expect(await ensureConsent({ repository: root, target })).toBe('confirmed before');
    expect(ask).toHaveBeenCalledOnce();
  });

  it('stops, and remembers nothing, after a no', async () => {
    const root = folder();
    await expect(ensureConsent({ repository: root, target, ask: async () => false })).rejects.toThrow(/did not agree/);
    expect(hasConsent(root, target)).toBe(false);
  });

  it('lets one run through with --yes-send, and does not remember it', async () => {
    const root = folder();
    expect(await ensureConsent({ repository: root, target, yesSend: true })).toBe('given by --yes-send');
    expect(hasConsent(root, target)).toBe(false);
    expect(existsSync(consentFile(root))).toBe(false);
  });

  it('asks again for another provider or another address', async () => {
    const root = folder();
    rememberConsent(root, target);
    expect(hasConsent(root, { provider: 'openai', host: 'api.openai.com' })).toBe(false);
    expect(hasConsent(root, { provider: 'anthropic', host: 'proxy.example.com' })).toBe(false);
    await expect(
      ensureConsent({ repository: root, target: { provider: 'anthropic', host: 'proxy.example.com' } }),
    ).rejects.toThrow(ConsentError);
  });

  it('keeps its answer in evidry/local, out of Git, and holds no secret', () => {
    const root = folder();
    rememberConsent(root, target, new Date('2026-12-03T10:00:00Z'));
    expect(JSON.parse(readFileSync(consentFile(root), 'utf8'))).toEqual({
      version: 1,
      confirmed: [{ provider: 'anthropic', host: 'api.anthropic.com', date: '2026-12-03' }],
    });
    expect(readFileSync(join(root, 'evidry', '.gitignore'), 'utf8')).toBe('local/\nreport.md\n');
  });

  it('does not change a .gitignore that is already there', () => {
    const root = folder({ 'evidry/.gitignore': 'local/\nreport.md\nmore\n' });
    rememberConsent(root, target);
    expect(readFileSync(join(root, 'evidry', '.gitignore'), 'utf8')).toBe('local/\nreport.md\nmore\n');
  });

  it('treats a damaged consent file as no consent', () => {
    const root = folder({ 'evidry/local/consent.json': '{ not json' });
    expect(hasConsent(root, target)).toBe(false);
    rememberConsent(root, target);
    expect(hasConsent(root, target)).toBe(true);
  });
});
