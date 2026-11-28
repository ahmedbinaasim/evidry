import { describe, expect, it } from 'vitest';
import { disallowed, isAllowed } from '../scripts/check-licenses.mjs';

describe('licence check', () => {
  it.each(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', '(GPL-3.0-only OR MIT)'])(
    'allows %s',
    (id) => {
      expect(isAllowed(id)).toBe(true);
    },
  );

  it.each(['GPL-3.0-only', 'AGPL-3.0-or-later', 'MPL-2.0', '(MIT AND GPL-2.0-only)', undefined])(
    'refuses %s',
    (id) => {
      expect(isAllowed(id)).toBe(false);
    },
  );

  it('checks shipped packages and ignores development ones', () => {
    const lockfile = {
      packages: {
        '': { license: 'MIT' },
        'node_modules/shipped': { license: 'GPL-3.0-only' },
        'node_modules/unknown': {},
        'node_modules/tool': { license: 'GPL-3.0-only', dev: true },
      },
    };
    expect(disallowed(lockfile)).toEqual([
      'node_modules/shipped: GPL-3.0-only',
      'node_modules/unknown: no licence recorded',
    ]);
  });
});
