import { z } from 'zod';




const booleanFlag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((v) => v === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    
    METRICS_PORT: z.coerce.number().int().positive().default(9464),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
    JWT_ACCESS_PRIVATE_KEY: z.string().min(1, 'JWT_ACCESS_PRIVATE_KEY is required'),
    JWT_ACCESS_PUBLIC_KEY: z.string().min(1, 'JWT_ACCESS_PUBLIC_KEY is required'),
    ENCRYPTION_KEY: z.string().min(1, 'ENCRYPTION_KEY is required'),
    BLIND_INDEX_KEY: z.string().min(1, 'BLIND_INDEX_KEY is required'),
    CORS_ORIGIN: z.string().min(1, 'CORS_ORIGIN is required'),
    
    
    
    
    
    
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    
    
    
    
    
    BACKDATE_WINDOW_DAYS: z.coerce.number().int().min(0).max(31).default(3),
    COLLECTION_MAX_TRY: z.coerce.number().int().positive().max(1_000_000_000).default(1_000_000),
    STAFF_OVERPAYMENT_LIMIT_TRY: z.coerce.number().int().min(0).max(1_000_000_000).default(10_000),
    COOKIE_DOMAIN: z.string().optional(),
    S3_ENDPOINT: z.string().min(1, 'S3_ENDPOINT is required'),
    S3_REGION: z.string().min(1, 'S3_REGION is required'),
    S3_BUCKET: z.string().min(1, 'S3_BUCKET is required'),
    S3_ACCESS_KEY: z.string().min(1, 'S3_ACCESS_KEY is required'),
    S3_SECRET_KEY: z.string().min(1, 'S3_SECRET_KEY is required'),
    S3_FORCE_PATH_STYLE: booleanFlag(true),

    
    
    
    
    COMMS_MODE: z.enum(['log', 'live']).default('log'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: booleanFlag(false), 
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM: z.string().optional(),
    TWILIO_ACCOUNT_SID: z.string().optional(),
    TWILIO_AUTH_TOKEN: z.string().optional(),
    TWILIO_FROM: z.string().optional(),
    TWILIO_API_BASE: z.string().url().default('https://api.twilio.com'),
    
    
    
    AUTOMATED_DEBTOR_SMS_ENABLED: booleanFlag(false),

    
    
    
    
    
    
    
    WEBHOOK_ALLOW_LOCAL_TARGETS: booleanFlag(false),
    WEBHOOK_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(10_000),

    
    
    
    
    
    
    AI_ASSIST_ENABLED: booleanFlag(false),
    ANTHROPIC_API_KEY: z.string().optional(),
    AI_ASSIST_MODEL: z.string().min(1).default('claude-opus-5-5'),
    AI_ASSIST_TIMEOUT_MS: z.coerce.number().int().positive().max(60_000).default(20_000),
    
    
    AI_PROMISE_MAX_DAYS: z.coerce.number().int().min(1).max(365).default(90),

    
    
    
    
    
    AI_FORENSICS_ENABLED: booleanFlag(false),
    AI_FORENSICS_MODEL: z.string().min(1).default('claude-opus-5-5'),
    AI_FORENSICS_TIMEOUT_MS: z.coerce.number().int().positive().max(600_000).default(120_000),
    
    AI_FORENSICS_MAX_STEPS: z.coerce.number().int().min(1).max(50).default(12),
    AI_FORENSICS_MAX_TOKENS: z.coerce.number().int().min(10_000).max(2_000_000).default(250_000),
    
    
    FORENSIC_REPOST_WINDOW_MINUTES: z.coerce.number().int().min(0).max(24 * 60).default(30),
  })
  .superRefine((v, ctx) => {
    if (v.NODE_ENV === 'production' && v.WEBHOOK_ALLOW_LOCAL_TARGETS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['WEBHOOK_ALLOW_LOCAL_TARGETS'], message: 'must be false in production' });
    }
    if (v.AI_ASSIST_ENABLED && !v.ANTHROPIC_API_KEY) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ANTHROPIC_API_KEY'], message: 'ANTHROPIC_API_KEY is required when AI_ASSIST_ENABLED=true' });
    }
    if (v.AI_FORENSICS_ENABLED && !v.ANTHROPIC_API_KEY) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ANTHROPIC_API_KEY'], message: 'ANTHROPIC_API_KEY is required when AI_FORENSICS_ENABLED=true' });
    }
    if (v.COMMS_MODE !== 'live') return;
    for (const key of ['SMTP_HOST', 'SMTP_FROM', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'] as const) {
      if (!v[key]) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required when COMMS_MODE=live` });
      }
    }
  });



export const env = envSchema.parse(process.env);

export type Env = z.infer<typeof envSchema>;
