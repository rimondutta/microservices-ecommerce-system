import { z } from 'zod';
import { BaseServiceEnvSchema, MongoEnvSchema, validateEnv } from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const AuthEnvSchema = BaseServiceEnvSchema.merge(MongoEnvSchema).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  SERVICE_NAME: z.string().min(1).default('auth-service'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET is required'),
  INTERNAL_SERVICE_SECRET: z.string().min(16, 'INTERNAL_SERVICE_SECRET is required'),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  RABBITMQ_URL: z.string().optional().default(''),
  REQUIRE_GATEWAY_SIGNATURE: BooleanFlagSchema,
});

export type AuthEnv = z.infer<typeof AuthEnvSchema>;

export function loadAuthEnv(
  source: Record<string, string | undefined> = process.env
): AuthEnv {
  return validateEnv(AuthEnvSchema, source);
}
