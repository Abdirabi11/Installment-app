import { createServer, type Server } from 'node:http';

import { collectDefaultMetrics, Counter, Gauge, Registry } from 'prom-client';

import { logWithContext } from './logger.js';

// §20 — prom-client. One registry per process; the worker serves it on an
// internal-only port (startMetricsServer). Domain metrics are added here as
// the jobs that feed them land.
export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry });

// §12.3 / §20 — "reconciliation_mismatches_total (alert on any non-zero)".
// A counter: alert on increase(reconciliation_mismatches_total[1d]) > 0.
// Labelled by check so the alert says *which* invariant broke.
export const reconciliationMismatchesTotal = new Counter({
  name: 'reconciliation_mismatches_total',
  help: 'Mismatches found by the nightly reconciliation job, by check (§12.3). Any increase is an incident.',
  labelNames: ['check'] as const,
  registers: [metricsRegistry],
});

// The dead-man's switch for the safety net itself: alert if this stops
// advancing (e.g. time() - reconciliation_last_run_timestamp_seconds > 26h),
// because a reconciliation job that silently stopped running reports zero
// mismatches forever.
export const reconciliationLastRunTimestamp = new Gauge({
  name: 'reconciliation_last_run_timestamp_seconds',
  help: 'Unix time the nightly reconciliation last completed.',
  registers: [metricsRegistry],
});

// Plain node:http, no framework: GET /metrics only. Bound inside the
// container network and never published by docker-compose (§20: "/metrics
// bound to the internal network only") — Prometheus scrapes worker:<port>.
export const startMetricsServer = (port: number): Server => {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    metricsRegistry
      .metrics()
      .then((body) => {
        res.writeHead(200, { 'content-type': metricsRegistry.contentType }).end(body);
      })
      .catch((err: unknown) => {
        logWithContext('error', 'metrics scrape failed', { error: err instanceof Error ? err.message : err });
        res.writeHead(500).end();
      });
  });
  server.listen(port, () => logWithContext('info', 'metrics server listening', { port }));
  return server;
};
