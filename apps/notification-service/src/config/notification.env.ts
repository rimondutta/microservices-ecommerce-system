import { z } from 'zod';
import { BaseServiceEnvSchema, MongoEnvSchema, validateEnv } from '@toyhourse/config';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const NotificationEnvSchema = BaseServiceEnvSchema.merge(MongoEnvSchema).extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4008),
  SERVICE_NAME: z.string().min(1).default('notification-service'),
  INTERNAL_SERVICE_SECRET: z.string().min(16, 'INTERNAL_SERVICE_SECRET is required'),
  USER_SERVICE_URL: z.string().url().default('http://localhost:4002'),
  RABBITMQ_URL: z.string().optional().default(''),
  REQUIRE_GATEWAY_SIGNATURE: BooleanFlagSchema,
  EMAIL_HOST: z.string().optional().default(''),
  EMAIL_PORT: z.coerce.number().int().default(465),
  EMAIL_USER: z.string().optional().default(''),
  EMAIL_PASS: z.string().optional().default(''),
  EMAIL_FROM: z.string().default('Toy Hourse <no-reply@toyhourse.com>'),
  ADMIN_EMAIL: z.string().optional().default(''),
  TELEGRAM_BOT_TOKEN: z.string().optional().default(''),
  TELEGRAM_CHAT_ID: z.string().optional().default(''),
  SITE_URL: z.string().default('https://toyhourse.com'),
});

export type NotificationEnv = z.infer<typeof NotificationEnvSchema>;

export function loadNotificationEnv(
  source: Record<string, string | undefined> = process.env
): NotificationEnv {
  return validateEnv(NotificationEnvSchema, source);
}
