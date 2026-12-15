import { z } from 'zod';

export const ObjectIdStringSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, 'Must be a valid 24-character hex ObjectId');

export const UserRoleSchema = z.enum(['admin', 'manager', 'customer']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const PaymentMethodSchema = z.enum(['card', 'cod', 'bkash']);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

export const PaymentStatusSchema = z.enum(['pending', 'paid', 'failed', 'refunded']);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const FulfillmentStatusSchema = z.enum([
  'unfulfilled',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
]);
export type FulfillmentStatus = z.infer<typeof FulfillmentStatusSchema>;

export const ShippingZoneSchema = z.enum(['inside_dhaka', 'outside_dhaka']);
export type ShippingZone = z.infer<typeof ShippingZoneSchema>;

export const OrderSourceSchema = z.enum(['web', 'ai_agent', 'mobile']);
export type OrderSource = z.infer<typeof OrderSourceSchema>;

export const PaginationMetaSchema = z.object({
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
});
export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export interface ApiEnvelope<TData, TMeta = PaginationMeta | null> {
  success: boolean;
  data: TData | null;
  meta?: TMeta;
  error: string | Record<string, unknown> | null;
  correlationId?: string;
}

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
export const INTERNAL_SERVICE_TOKEN_HEADER = 'x-internal-service-token';
