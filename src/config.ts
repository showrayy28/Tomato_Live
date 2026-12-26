import { z } from 'zod';
import { config as loadEnv } from 'dotenv';

// Load environment variables from .env file
loadEnv();

// Config schema with Zod validation
const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().url().min(1, 'REDIS_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  WEBHOOK_SECRET: z.string().min(1, 'WEBHOOK_SECRET is required'),
  
  // Optional configs
  ENABLE_EVAL_HOOKS: z.coerce.boolean().default(false),
  OPENAI_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default('gpt-4'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  SURGE_ENABLED: z.coerce.boolean().default(false),
  BATCHING_ENABLED: z.coerce.boolean().default(false),
  RATE_LIMITING_ENABLED: z.coerce.boolean().default(false),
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
