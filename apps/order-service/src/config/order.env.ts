import { z } from 'zod';
import { BaseServiceEnvSchema, MongoEnvSchema, validateEnv } from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const OrderEnvSchema = BaseServiceEnvSchema.merge(MongoEnvSchema).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4005),
  SERVICE_NAME: z.string().min(1).default('order-service'),
  INTERNAL_SERVICE_SECRET: z.string().min(16, 'INTERNAL_SERVICE_SECRET is required'),
  CATALOG_SERVICE_URL: z.string().url().default('http://localhost:4003'),
  INVENTORY_SERVICE_URL: z.string().url().default('http://localhost:4004'),
  RESERVATION_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  RABBITMQ_URL: z.string().optional().default(''),
  REQUIRE_GATEWAY_SIGNATURE: BooleanFlagSchema,
  COMPANY_NAME: z.string().default('Toy Hourse'),
  COMPANY_PHONE: z.string().default(''),
  COMPANY_EMAIL: z.string().default('support@toyhourse.com'),
  COMPANY_ADDRESS: z.string().default('Dhaka, Bangladesh'),
});

export type OrderEnv = z.infer<typeof OrderEnvSchema>;

export function loadOrderEnv(
  source: Record<string, string | undefined> = process.env
): OrderEnv {
  return validateEnv(OrderEnvSchema, source);
}
