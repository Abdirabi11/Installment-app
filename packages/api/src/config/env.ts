import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  // Worker's internal Prometheus endpoint (§20) — never published outside the container network.
  METRICS_PORT: z.coerce.number().int().positive().default(9464),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  JWT_ACCESS_PRIVATE_KEY: z.string().min(1, 'JWT_ACCESS_PRIVATE_KEY is required'),
  JWT_ACCESS_PUBLIC_KEY: z.string().min(1, 'JWT_ACCESS_PUBLIC_KEY is required'),
  ENCRYPTION_KEY: z.string().min(1, 'ENCRYPTION_KEY is required'),
  BLIND_INDEX_KEY: z.string().min(1, 'BLIND_INDEX_KEY is required'),
  CORS_ORIGIN: z.string().min(1, 'CORS_ORIGIN is required'),
  COOKIE_DOMAIN: z.string().optional(),
  S3_ENDPOINT: z.string().min(1, 'S3_ENDPOINT is required'),
  S3_REGION: z.string().min(1, 'S3_REGION is required'),
  S3_BUCKET: z.string().min(1, 'S3_BUCKET is required'),
  S3_ACCESS_KEY: z.string().min(1, 'S3_ACCESS_KEY is required'),
  S3_SECRET_KEY: z.string().min(1, 'S3_SECRET_KEY is required'),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),
});

// The process refuses to start with a missing or malformed secret rather than
// failing at 3am — see ARCHITECTURE.md §6.2.
export const env = envSchema.parse(process.env);

export type Env = z.infer<typeof envSchema>;
