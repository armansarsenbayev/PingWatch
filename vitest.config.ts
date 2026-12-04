import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Process entry points only wire things together; their parts are tested directly.
      exclude: ['src/api.ts', 'src/worker.ts', 'src/scheduler.ts', 'src/migrate.ts'],
      reporter: ['text-summary', 'html', 'lcov'],
      thresholds: { lines: 75, functions: 75, branches: 70, statements: 75 },
    },
    projects: [
      {
        test: { name: 'unit', include: ['test/unit/**/*.test.ts'] },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          globalSetup: ['test/global-setup.ts'],
          // One shared database: run files one after another.
          fileParallelism: false,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
