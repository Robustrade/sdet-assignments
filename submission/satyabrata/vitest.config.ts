import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/specs/**/*.spec.ts'],
    environment: 'node',
    // node:sqlite is flagged experimental on some Node versions; the warning is noise here.
    poolOptions: { forks: { execArgv: ['--disable-warning=ExperimentalWarning'] } },
    coverage: { include: ['src/**'], reporter: ['text', 'html'] },
  },
});
