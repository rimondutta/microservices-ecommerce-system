import { z } from 'zod';
import {
  BaseServiceEnvSchema,
  MongoEnvSchema,
  RedisEnvSchema,
  validateEnv,
} from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const CatalogEnvSchema = BaseServiceEnvSchema.merge(MongoEnvSchema)
  .merge(RedisEnvSchema)
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535).default(4003),
    SERVICE_NAME: z.string().min(1).default('catalog-service'),
    INTERNAL_SERVICE_SECRET: z.string().min(16, 'INTERNAL_SERVICE_SECRET is required'),
    RABBITMQ_URL: z.string().optional().default(''),
    REQUIRE_GATEWAY_SIGNATURE: BooleanFlagSchema,
  });

export type CatalogEnv = z.infer<typeof CatalogEnvSchema>;

export function loadCatalogEnv(
  source: Record<string, string | undefined> = process.env
): CatalogEnv {
  return validateEnv(CatalogEnvSchema, source);
}
