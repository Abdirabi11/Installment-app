import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup-env.ts'],
    // Several suites (reports.repository, reconciliation.service,
    // concurrency) are real-database integration tests sharing one live
    // Postgres instance. Vitest's default per-file parallelism lets a
    // whole-table scan in one file (e.g. runNightlyReconciliation) observe
    // another file's fixture mid-creation as a false-positive mismatch —
    // a test-harness race, not a product bug, but it pollutes
    // ReconciliationFinding with noise. Running files sequentially costs
    // nothing at this suite's size and removes the race entirely.
    fileParallelism: false,
  },
});
