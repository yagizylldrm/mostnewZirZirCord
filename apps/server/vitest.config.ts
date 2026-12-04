import { defineConfig } from 'vitest/config';
import { testDatabaseUrl, testRedisUrl } from './test/test-env.ts';

// Tests never run against the dev database or Redis index: see test/test-env.ts.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    globalSetup: ['test/global-setup.ts'],
    env: {
      PRESENCE_GRACE_SECONDS: '1',
      DATABASE_URL: testDatabaseUrl(),
      REDIS_URL: testRedisUrl(),
    },
  },
});
