import { z } from 'zod';

/**
 * Strips whitespace and surrounding single/double quotes from env vars
 * (prevents Docker --env-file and CI quoting issues).
 */
export function cleanEnv(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^["'](.*)["']$/, '$1').trim();
}

export function cleanEnvObject(
  source: Record<string, string | undefined> = process.env
): Record<string, string | undefined> {
  const cleaned: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(source)) {
    cleaned[key] = value === undefined ? undefined : cleanEnv(value);
  }
  return cleaned;
}

export const BaseServiceEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SERVICE_NAME: z.string().min(1).default('ecommerce-service'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export const MongoEnvSchema = z.object({
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  MONGO_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
});

export const RedisEnvSchema = z.object({
  REDIS_URL: z.string().min(1).optional(),
  UPSTASH_REDIS_REST_URL: z.string().url().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),
});

export const RabbitMqEnvSchema = z.object({
  RABBITMQ_URL: z.string().min(1, 'RABBITMQ_URL is required'),
  RABBITMQ_PREFETCH: z.coerce.number().int().min(1).max(100).default(10),
});

export const InternalAuthEnvSchema = z.object({
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  INTERNAL_SERVICE_SECRET: z
    .string()
    .min(32, 'INTERNAL_SERVICE_SECRET must be at least 32 characters'),
});

/**
 * Validates environment variables fail-fast on startup and returns typed config.
 * Never logs raw secret values in validation errors.
 */
export function validateEnv<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  source: Record<string, string | undefined> = process.env
): z.infer<TSchema> {
  const cleaned = cleanEnvObject(source);
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    const summary = Object.entries(fieldErrors)
      .map(([key, msgs]) => `${key}: ${(msgs as string[] | undefined)?.join(', ') ?? 'invalid'}`)
      .join('; ');
    throw new Error(`[config] Environment validation failed: ${summary}`);
  }
  return parsed.data;
}
