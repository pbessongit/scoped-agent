import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/replay/**/*.test.ts'],
    testTimeout: 600_000,
  },
});
