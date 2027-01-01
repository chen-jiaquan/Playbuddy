import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/**/test/**/*.test.ts',
      'services/**/test/**/*.test.ts',
      'clients/**/test/**/*.test.ts',
      'tests/miniprogram/**/*.test.ts'
    ],
    environment: 'node',
    testTimeout: 20000,
    coverage: {
      include: ['packages/core/src/**', 'services/api/src/**', 'clients/local-core/src/**']
    }
  }
});
