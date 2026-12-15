import { z } from 'zod';
import {
  FulfillmentStatusSchema,
  ObjectIdStringSchema,
  OrderSourceSchema,
  PaymentMethodSchema,
  ShippingZoneSchema,
} from './common.js';

export const OrderItemInputSchema = z.object({
  productId: ObjectIdStringSchema,
  variantId: ObjectIdStringSchema.optional(),
  quantity: z.number().int().min(1).max(99),
  variantOptions: z.record(z.string(), z.string()).optional(),
});
export type OrderItemInput = z.infer<typeof OrderItemInputSchema>;

export const ShippingAddressInputSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  email: z.string().trim().email().max(254).optional(),
  phone: z.string().trim().min(5).max(30),
  addressLine1: z.string().trim().min(2).max(300),
  city: z.string().trim().min(1).max(80).default('Dhaka'),
  postcode: z.string().trim().max(20).optional().default(''),
  country: z.string().trim().max(60).optional().default('Bangladesh'),
});
export type ShippingAddressInput = z.infer<typeof ShippingAddressInputSchema>;

export const CreateOrderRequestSchema = z.object({
  userId: ObjectIdStringSchema.optional(),
  customerName: z.string().trim().min(1).max(120),
  customerEmail: z.string().trim().email().max(254).optional(),
  items: z.array(OrderItemInputSchema).min(1).max(50),
  shippingAddress: ShippingAddressInputSchema,
  paymentMethod: PaymentMethodSchema.default('cod'),
  shippingZone: ShippingZoneSchema.default('inside_dhaka'),
  notes: z.string().trim().max(500).optional(),
  couponCode: z.string().trim().max(64).optional(),
  source: OrderSourceSchema.default('web'),
});
export type CreateOrderRequest = z.infer<typeof CreateOrderRequestSchema>;

export const ReserveInventoryItemSchema = z.object({
  productId: ObjectIdStringSchema,
  variantId: ObjectIdStringSchema.optional(),
  quantity: z.number().int().min(1).max(99),
});

export const ReserveInventoryRequestSchema = z.object({
  orderId: ObjectIdStringSchema,
  idempotencyKey: z.string().trim().min(8).max(128),
  ttlSeconds: z.number().int().min(60).max(3600).default(900),
  items: z.array(ReserveInventoryItemSchema).min(1).max(50),
});
export type ReserveInventoryRequest = z.infer<typeof ReserveInventoryRequestSchema>;

export const ReleaseInventoryRequestSchema = z.object({
  orderId: ObjectIdStringSchema,
  reason: z.string().trim().min(1).max(200),
});
export type ReleaseInventoryRequest = z.infer<typeof ReleaseInventoryRequestSchema>;

export const CreatePaymentIntentRequestSchema = z.object({
  orderId: ObjectIdStringSchema,
  amountBdt: z.number().positive(),
  currency: z.enum(['bdt', 'usd']).default('bdt'),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});
export type CreatePaymentIntentRequest = z.infer<typeof CreatePaymentIntentRequestSchema>;

export const UpdateOrderStatusRequestSchema = z.object({
  fulfillmentStatus: FulfillmentStatusSchema.optional(),
  courierName: z.string().trim().max(80).optional(),
  trackingId: z.string().trim().max(120).optional(),
  timelineNote: z.string().trim().max(300).optional(),
});
export type UpdateOrderStatusRequest = z.infer<typeof UpdateOrderStatusRequestSchema>;
