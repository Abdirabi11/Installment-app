import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Docker production build (apps/web/Dockerfile): the runner stage copies
  // only .next/standalone + .next/static + public — a self-contained
  // server.js with a pruned node_modules traced from actual imports,
  // instead of the full node_modules + source `next start` needs.
  output: "standalone",
  poweredByHeader: false,
  // @alacak-takip/shared and @alacak-takip/domain both ship their
  // "main"/"types" as raw .ts source (no build step — see each package's
  // package.json), so Next's bundler must be told to run them through the
  // same transpilation as first-party code rather than treating them as
  // pre-built node_modules output. @alacak-takip/domain is pulled in only
  // for its pure generateSchedule() — the plan wizard's local preview
  // (apps/web/src/app/(dashboard)/customers/[id]/files/new) reuses the
  // exact function plan.service.ts calls server-side, rather than
  // duplicating the rounding/fixed-due-day math in the frontend.
  transpilePackages: ["@alacak-takip/shared", "@alacak-takip/domain"],
  webpack: (config) => {
    // packages/shared's own source uses NodeNext-style relative imports
    // (e.g. `export * from './money/index.js'` where only index.ts exists
    // on disk) — Node's and tsc's "bundler"/NodeNext resolution both
    // understand a .js specifier resolving to a .ts file, but webpack's
    // resolver does not by default. extensionAlias teaches it the same
    // rule: when a `.js` import can't be found as-is, also try `.ts`/`.tsx`.
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
};

export default nextConfig;
