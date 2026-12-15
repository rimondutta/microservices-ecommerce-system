import { z } from 'zod';
import { BaseServiceEnvSchema, MongoEnvSchema, validateEnv } from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const UserEnvSchema = BaseServiceEnvSchema.merge(MongoEnvSchema).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4002),
  SERVICE_NAME: z.string().min(1).default('user-service'),
  INTERNAL_SERVICE_SECRET: z.string().min(16, 'INTERNAL_SERVICE_SECRET is required'),
  RABBITMQ_URL: z.string().optional().default(''),
  REQUIRE_GATEWAY_SIGNATURE: BooleanFlagSchema,
});

export type UserEnv = z.infer<typeof UserEnvSchema>;

export function loadUserEnv(
  source: Record<string, string | undefined> = process.env
): UserEnv {
  return validateEnv(UserEnvSchema, source);
}
