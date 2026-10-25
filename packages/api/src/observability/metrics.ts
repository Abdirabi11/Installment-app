import { createServer, type Server } from 'node:http';

import { collectDefaultMetrics, Counter, Gauge, Registry } from 'prom-client';

import { logWithContext } from './logger.js';




export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry });




export const reconciliationMismatchesTotal = new Counter({
  name: 'reconciliation_mismatches_total',
  help: 'Mismatches found by the nightly reconciliation job, by check (§12.3). Any increase is an incident.',
  labelNames: ['check'] as const,
  registers: [metricsRegistry],
});





export const reconciliationLastRunTimestamp = new Gauge({
  name: 'reconciliation_last_run_timestamp_seconds',
  help: 'Unix time the nightly reconciliation last completed.',
  registers: [metricsRegistry],
});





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





export const webhookDeliveryFailuresTotal = new Counter({
  name: 'webhook_delivery_failures_total',
  help: 'Failed outbound webhook delivery attempts (§19, §20).',
  registers: [metricsRegistry],
});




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
