import { z } from 'zod';
import { BaseServiceEnvSchema, RedisEnvSchema, validateEnv } from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const GatewayEnvSchema = BaseServiceEnvSchema.merge(RedisEnvSchema).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  SERVICE_NAME: z.string().min(1).default('api-gateway'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET is required (min 16 chars)'),
  INTERNAL_SERVICE_SECRET: z
    .string()
    .min(16, 'INTERNAL_SERVICE_SECRET is required (min 16 chars)'),
  MOBILE_ALLOWED_ORIGINS: z
    .string()
    .default('https://toyhourse.com,https://www.toyhourse.com,https://app.toyhourse.com'),
  LEGACY_MONOLITH_URL: z.string().url().default('http://localhost:3000'),
  AUTH_SERVICE_URL: z.string().url().default('http://localhost:4001'),
  USER_SERVICE_URL: z.string().url().default('http://localhost:4002'),
  CATALOG_SERVICE_URL: z.string().url().default('http://localhost:4003'),
  INVENTORY_SERVICE_URL: z.string().url().default('http://localhost:4004'),
  ORDER_SERVICE_URL: z.string().url().default('http://localhost:4005'),
  PAYMENT_SERVICE_URL: z.string().url().default('http://localhost:4006'),
  PROMOTION_SERVICE_URL: z.string().url().default('http://localhost:4007'),
  NOTIFICATION_SERVICE_URL: z.string().url().default('http://localhost:4008'),
  USE_AUTH_SERVICE: BooleanFlagSchema,
  USE_USER_SERVICE: BooleanFlagSchema,
  USE_CATALOG_SERVICE: BooleanFlagSchema,
  USE_INVENTORY_SERVICE: BooleanFlagSchema,
  USE_ORDER_SERVICE: BooleanFlagSchema,
  USE_PAYMENT_SERVICE: BooleanFlagSchema,
  USE_PROMOTION_SERVICE: BooleanFlagSchema,
  USE_NOTIFICATION_SERVICE: BooleanFlagSchema,
  PROXY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
});

export type GatewayEnv = z.infer<typeof GatewayEnvSchema>;

export function loadGatewayEnv(
  source: Record<string, string | undefined> = process.env
): GatewayEnv {
  return validateEnv(GatewayEnvSchema, source);
}
