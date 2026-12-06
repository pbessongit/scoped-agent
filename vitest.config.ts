import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // The recorded eval replay takes minutes; it runs on its own (pnpm test:replay) and in CI.
    exclude: ['tests/replay/**', '**/node_modules/**'],
    // PGlite boots a WASM Postgres, often in beforeEach; give tests and hooks room on a slow machine.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
