import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/specs/**/*.spec.ts'],
    // Each test builds its own in-memory DB, so files are safe to run in parallel.
    restoreMocks: true,
  },
});
