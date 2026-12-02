import { defineConfig } from 'vitest/config';

// Only Evidry's own tests: sample projects added later have their own runners.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Many tests start real processes, and the first one on a cold machine can take seconds
    // (on GitHub's Windows machines, PowerShell does).
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
