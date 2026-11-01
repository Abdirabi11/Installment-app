import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// Unit tests for the web's pure modules (view switch, KPI and drill-down
// links). No DOM: components are covered by typecheck, lint and the build.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
