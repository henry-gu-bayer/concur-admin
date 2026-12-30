import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Suites that build a large fixture or a full browse index (hundreds of
 * thousands of records, 256 shards, every sort field) take tens of seconds of
 * pure CPU. Run them one at a time so they cannot starve each other or the
 * lighter suites sharing the machine, which is what made them time out.
 *
 * `spendProfilesBrowseIndex` is not listed: its large-snapshot case was cut to
 * 100,000 records (it asserts an access pattern, not throughput) and now costs
 * ~11 s, so it no longer needs isolation.
 */
const HEAVY_SUITES = [
  'server/concurUsers.test.ts',
  'server/concurSpendProfiles.test.ts',
  'server/activeUsersBrowseIndex.test.ts',
];

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    // A handful of server suites are CPU-bound rather than slow-on-IO, so the
    // default 5 s is a load-dependent race instead of a regression signal.
    testTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'default',
          include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts', 'viewer/**/*.test.ts', '*.test.ts'],
          exclude: [...HEAVY_SUITES, 'node_modules/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'heavy',
          include: HEAVY_SUITES,
          // One worker at a time: these files are the reason the full run was
          // timing out, and their fixtures are large enough to matter.
          fileParallelism: false,
          maxWorkers: 1,
          testTimeout: 300_000,
        },
      },
    ],
  },
});
