import { PrismaClient } from '@prisma/client';
import { z } from 'zod';










export const DEFAULT_CONNECTION_LIMIT = 10;

export const withConnectionLimit = (databaseUrl: string, limit: number): string => {
  const url = new URL(databaseUrl);
  if (!url.searchParams.has('connection_limit')) {
    url.searchParams.set('connection_limit', String(limit));
  }
  return url.toString();
};




const dbEnv = z
  .object({
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    DATABASE_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(100).default(DEFAULT_CONNECTION_LIMIT),
  })
  .parse(process.env);


export const prisma = new PrismaClient({
  datasourceUrl: withConnectionLimit(dbEnv.DATABASE_URL, dbEnv.DATABASE_CONNECTION_LIMIT),
});
