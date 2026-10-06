import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

// §25 "Postgres connection pool bounded". Prisma's own default is
// 2 × CPU cores + 1 connections per client — per process, so it grows with
// the host and with every api/worker replica until Postgres's
// max_connections (100 by default) is exhausted. The bound is explicit
// instead: DATABASE_CONNECTION_LIMIT per process (default 10), so the
// worst case is a known sum — e.g. 3 api + 2 worker replicas × 10 = 50,
// leaving headroom for migrations, backups and psql. A connection_limit
// already present in DATABASE_URL wins: that is an operator's explicit
// choice for this deployment.
export const DEFAULT_CONNECTION_LIMIT = 10;

export const withConnectionLimit = (databaseUrl: string, limit: number): string => {
  const url = new URL(databaseUrl);
  if (!url.searchParams.has('connection_limit')) {
    url.searchParams.set('connection_limit', String(limit));
  }
  return url.toString();
};

// Parsed here rather than via config/env.ts so scripts that only need the
// database (seed-admin, seed-dev-data) don't have to supply the whole API
// environment.
const dbEnv = z
  .object({
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    DATABASE_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(100).default(DEFAULT_CONNECTION_LIMIT),
  })
  .parse(process.env);

// Single shared client per process — Prisma pools connections internally.
export const prisma = new PrismaClient({
  datasourceUrl: withConnectionLimit(dbEnv.DATABASE_URL, dbEnv.DATABASE_CONNECTION_LIMIT),
});
