import { z } from 'zod';
import { config as loadEnv } from 'dotenv';

// Load environment variables from .env file
loadEnv();

// Strict boolean env parser (z.coerce.boolean() treats "false" as true!)
const envBoolean = z.preprocess((val) => {
  if (typeof val === 'string') {
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0' || normalized === '') return false;
  }
  return val;
}, z.boolean());

// Config schema with Zod validation
const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().url().min(1, 'DATABASE_URL is required'),
    REDIS_URL: z.string().url().min(1, 'REDIS_URL is required'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    PAYMENT_WEBHOOK_SECRET: z.string().optional(),
    WEBHOOK_SECRET: z.string().optional(),

    // Optional configs
    PG_POOL_MAX: z.coerce.number().int().min(2).max(50).default(10),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
    ENABLE_EVAL_HOOKS: envBoolean.default(false),
    RUN_EMBEDDED_WORKER: envBoolean.default(false),
    ALLOW_ADMIN_SELF_REGISTER: envBoolean.default(false),
    OPENAI_API_KEY: z.string().optional(),
    LLM_BASE_URL: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().url('LLM_BASE_URL must be a valid URL').default('https://api.openai.com/v1')
    ),
    LLM_MODEL: z.string().default('gpt-4'),
    LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
    SURGE_ENABLED: envBoolean.default(false),
    BATCHING_ENABLED: envBoolean.default(false),
    RATE_LIMITING_ENABLED: envBoolean.default(false),
  })
  .superRefine((data, ctx) => {
    const effective =
      data.PAYMENT_WEBHOOK_SECRET?.trim() || data.WEBHOOK_SECRET?.trim();
    if (!effective) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_WEBHOOK_SECRET'],
        message: 'PAYMENT_WEBHOOK_SECRET (or legacy WEBHOOK_SECRET) is required',
      });
    }
  })
  .transform((data) => {
    const effectiveWebhookSecret =
      data.PAYMENT_WEBHOOK_SECRET?.trim() || data.WEBHOOK_SECRET?.trim() || '';
    return {
      ...data,
      PAYMENT_WEBHOOK_SECRET: effectiveWebhookSecret,
      WEBHOOK_SECRET: effectiveWebhookSecret,
    };
  });

// Parse and validate environment variables at module load time
let config: z.infer<typeof ConfigSchema>;

try {
  config = ConfigSchema.parse(process.env);
  console.log('✅ Configuration validated successfully');
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error('❌ Configuration validation failed:');
    const issues = error.issues || [];
    issues.forEach(err => {
      console.error(`  - ${err.path.join('.')}: ${err.message}`);
    });
    process.exit(1);
  }
  throw error;
}

export { config };
export type Config = z.infer<typeof ConfigSchema>;
