import { z } from 'zod';
import { BaseServiceEnvSchema, MongoEnvSchema, validateEnv } from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const InventoryEnvSchema = BaseServiceEnvSchema.merge(MongoEnvSchema).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4004),
  SERVICE_NAME: z.string().min(1).default('inventory-service'),
  INTERNAL_SERVICE_SECRET: z.string().min(16, 'INTERNAL_SERVICE_SECRET is required'),
  RESERVATION_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  RABBITMQ_URL: z.string().optional().default(''),
  REQUIRE_GATEWAY_SIGNATURE: BooleanFlagSchema,
});

export type InventoryEnv = z.infer<typeof InventoryEnvSchema>;

export function loadInventoryEnv(
  source: Record<string, string | undefined> = process.env
): InventoryEnv {
  return validateEnv(InventoryEnvSchema, source);
}
