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

// §20 job_failures_total{queue}: every failed attempt, retried or not — a
// rising rate means something is flapping. jobs_dead_lettered_total{queue}:
// jobs that exhausted all attempts and landed in the dead-letter queue —
// alert on any increase.
export const jobFailuresTotal = new Counter({
  name: 'job_failures_total',
  help: 'Failed BullMQ job attempts, by queue (§20).',
  labelNames: ['queue'] as const,
  registers: [metricsRegistry],
});

export const jobsDeadLetteredTotal = new Counter({
  name: 'jobs_dead_lettered_total',
  help: 'BullMQ jobs that exhausted their attempts and were dead-lettered, by queue (§12.2).',
  labelNames: ['queue'] as const,
  registers: [metricsRegistry],
});

// §20 webhook_delivery_failures_total: every failed delivery attempt (non-2xx,
// network error, timeout, blocked target). The job's retries and the
// dead-letter queue are counted separately by job_failures_total{queue="webhook"}
// and jobs_dead_lettered_total{queue="webhook"}.
export const webhookDeliveryFailuresTotal = new Counter({
  name: 'webhook_delivery_failures_total',
  help: 'Failed outbound webhook delivery attempts (§19, §20).',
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
