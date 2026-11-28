import { defineConfig } from 'vitest/config';

// Only Evidry's own tests: sample projects added later have their own runners.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
});
