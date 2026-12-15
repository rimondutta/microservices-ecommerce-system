import { z } from 'zod';
import { BaseServiceEnvSchema, MongoEnvSchema, validateEnv } from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const PaymentEnvSchema = BaseServiceEnvSchema.merge(MongoEnvSchema).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4006),
  SERVICE_NAME: z.string().min(1).default('payment-service'),
  INTERNAL_SERVICE_SECRET: z.string().min(16, 'INTERNAL_SERVICE_SECRET is required'),
  ORDER_SERVICE_URL: z.string().url().default('http://localhost:4005'),
  CATALOG_SERVICE_URL: z.string().url().default('http://localhost:4003'),
  STRIPE_SECRET_KEY: z.string().optional().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().optional().default(''),
  RABBITMQ_URL: z.string().optional().default(''),
  REQUIRE_GATEWAY_SIGNATURE: BooleanFlagSchema,
});

export type PaymentEnv = z.infer<typeof PaymentEnvSchema>;

export function loadPaymentEnv(
  source: Record<string, string | undefined> = process.env
): PaymentEnv {
  return validateEnv(PaymentEnvSchema, source);
}
