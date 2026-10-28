// Production bundler for the Docker image (packages/api/Dockerfile) only —
// local dev still uses tsx (package.json's "dev" script), and `tsc --noEmit`
// remains the type-checking gate. Plain `tsc -p tsconfig.json` cannot
// produce a runnable artifact by itself: @alacak-takip/domain and
// @alacak-takip/shared both ship raw .ts as their package.json "main" (no
// build step — see each package's package.json), which a `node dist/
// server.js` with no TypeScript loader cannot import. esbuild bundles
// those two workspace packages' source directly into the output instead,
// while every real npm dependency stays external and is required normally
// from the production node_modules the Dockerfile installs alongside this.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

const external = Object.keys(pkg.dependencies ?? {}).filter((name) => !name.startsWith('@alacak-takip/'));

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external,
  sourcemap: false,
  logLevel: 'info',
  minify: true,
  keepNames: false,
  legalComments: 'none',
};

await build({ ...shared, entryPoints: ['src/server.ts'], outfile: 'dist/server.js' });
await build({ ...shared, entryPoints: ['src/worker.ts'], outfile: 'dist/worker.js' });
await build({ ...shared, entryPoints: ['scripts/seed-production.ts'], outfile: 'dist/seed-production.js' });