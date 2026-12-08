import { existsSync } from 'node:fs';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

if (existsSync('.env')) process.loadEnvFile('.env');

// Integration tests never touch the dev database.
const testEnv = {
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://fena:fena@localhost:5433/fena_test',
};

// SWC instead of esbuild: Nest's dependency injection needs decorator metadata.
const nest = () => swc.vite({ module: { type: 'es6' } });

export default defineConfig({
  test: {
    // The API and worker integration tests share one database, so test files run one at a time,
    // across projects too. The unit tests are fast enough that this costs little.
    maxWorkers: 1,
    minWorkers: 1,
    projects: [
      {
        test: { name: 'core', root: 'packages/core', environment: 'node' },
      },
      {
        // The web app's own Vite config (React plugin, @fena/shared alias), in a simulated browser.
        extends: './apps/web/vite.config.ts',
        test: { name: 'web', root: 'apps/web', environment: 'jsdom' },
      },
      {
        plugins: [nest()],
        test: {
          name: 'worker',
          root: 'apps/worker',
          environment: 'node',
          env: { ...testEnv, WORKER_POLL_INTERVAL_MS: '100' },
          globalSetup: ['../../scripts/test-db-setup.ts'],
        },
      },
      {
        plugins: [nest()],
        test: {
          name: 'api',
          root: 'apps/api',
          environment: 'node',
          env: testEnv,
          globalSetup: ['../../scripts/test-db-setup.ts'],
        },
      },
    ],
  },
});
