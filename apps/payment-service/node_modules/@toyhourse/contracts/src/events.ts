import { z } from 'zod';
import {
  FulfillmentStatusSchema,
  ObjectIdStringSchema,
  PaymentMethodSchema,
} from './common.js';

export const ECOMMERCE_EVENTS_EXCHANGE = 'ecommerce.events';
export const ECOMMERCE_RETRY_EXCHANGE = 'ecommerce.events.retry';
export const ECOMMERCE_DLX_EXCHANGE = 'ecommerce.events.dlx';

export const DomainEventType = {
  ORDER_CREATED: 'ORDER_CREATED',
  ORDER_CONFIRMED: 'ORDER_CONFIRMED',
  ORDER_CANCELLED: 'ORDER_CANCELLED',
  ORDER_STATUS_UPDATED: 'ORDER_STATUS_UPDATED',
  PAYMENT_REQUESTED: 'PAYMENT_REQUESTED',
  PAYMENT_SUCCESS: 'PAYMENT_SUCCESS',
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  STOCK_RESERVED: 'STOCK_RESERVED',
  STOCK_RELEASED: 'STOCK_RELEASED',
  PRODUCT_CREATED: 'PRODUCT_CREATED',
  PRODUCT_UPDATED: 'PRODUCT_UPDATED',
  NOTIFICATION_REQUESTED: 'NOTIFICATION_REQUESTED',
} as const;

export type DomainEventName = (typeof DomainEventType)[keyof typeof DomainEventType];

export const RoutingKeyMap: Record<DomainEventName, string> = {
  ORDER_CREATED: 'order.created',
  ORDER_CONFIRMED: 'order.confirmed',
  ORDER_CANCELLED: 'order.cancelled',
  ORDER_STATUS_UPDATED: 'order.status.updated',
  PAYMENT_REQUESTED: 'payment.requested',
  PAYMENT_SUCCESS: 'payment.success',
  PAYMENT_FAILED: 'payment.failed',
  STOCK_RESERVED: 'stock.reserved',
  STOCK_RELEASED: 'stock.released',
  PRODUCT_CREATED: 'product.created',
  PRODUCT_UPDATED: 'product.updated',
  NOTIFICATION_REQUESTED: 'notification.requested',
};

export const EventEnvelopeSchema = <TPayload extends z.ZodTypeAny>(payloadSchema: TPayload) =>
  z.object({
    eventId: z.string().uuid(),
    eventType: z.string().min(1),
    version: z.literal('1.0'),
    occurredAt: z.string().datetime(),
    correlationId: z.string().min(1),
    producer: z.string().min(1),
    payload: payloadSchema,
  });

export interface DomainEventEnvelope<TPayload = unknown> {
  eventId: string;
  eventType: DomainEventName;
  version: '1.0';
  occurredAt: string;
  correlationId: string;
  producer: string;
  payload: TPayload;
}

export const OrderEventItemSchema = z.object({
  productId: ObjectIdStringSchema,
  variantId: ObjectIdStringSchema.optional(),
  title: z.string(),
  quantity: z.number().int().positive(),
  price: z.number().nonnegative(),
});

export const OrderCreatedPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  userId: ObjectIdStringSchema.optional(),
  customerName: z.string(),
  customerEmail: z.string().email().optional(),
  paymentMethod: PaymentMethodSchema,
  totalAmount: z.number().nonnegative(),
  shippingCost: z.number().nonnegative(),
  couponCode: z.string().optional(),
  items: z.array(OrderEventItemSchema).min(1),
});
export type OrderCreatedPayload = z.infer<typeof OrderCreatedPayloadSchema>;

export const OrderConfirmedPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  invoiceNumber: z.string().optional(),
  userId: ObjectIdStringSchema.optional(),
  customerEmail: z.string().email().optional(),
  totalAmount: z.number().nonnegative(),
  couponCode: z.string().optional(),
});
export type OrderConfirmedPayload = z.infer<typeof OrderConfirmedPayloadSchema>;

export const OrderCancelledPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  reason: z.string(),
  couponCode: z.string().optional(),
  items: z.array(
    z.object({
      productId: ObjectIdStringSchema,
      variantId: ObjectIdStringSchema.optional(),
      quantity: z.number().int().positive(),
    })
  ),
});
export type OrderCancelledPayload = z.infer<typeof OrderCancelledPayloadSchema>;

export const OrderStatusUpdatedPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  userId: ObjectIdStringSchema.optional(),
  customerEmail: z.string().email().optional(),
  fulfillmentStatus: FulfillmentStatusSchema,
  courierStatus: z.string().optional(),
  trackingUrl: z.string().optional(),
});
export type OrderStatusUpdatedPayload = z.infer<typeof OrderStatusUpdatedPayloadSchema>;

export const PaymentRequestedPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  amount: z.number().positive(),
  currency: z.enum(['bdt', 'usd']).default('bdt'),
  paymentMethod: PaymentMethodSchema,
  idempotencyKey: z.string().min(8),
});
export type PaymentRequestedPayload = z.infer<typeof PaymentRequestedPayloadSchema>;

export const PaymentSuccessPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  paymentTransactionId: z.string(),
  providerIntentId: z.string(),
  amount: z.number().positive(),
  currency: z.string(),
  paidAt: z.string().datetime(),
});
export type PaymentSuccessPayload = z.infer<typeof PaymentSuccessPayloadSchema>;

export const PaymentFailedPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  paymentTransactionId: z.string(),
  providerIntentId: z.string().optional(),
  reason: z.string(),
});
export type PaymentFailedPayload = z.infer<typeof PaymentFailedPayloadSchema>;

export const StockItemDeltaSchema = z.object({
  productId: ObjectIdStringSchema,
  variantId: ObjectIdStringSchema.optional(),
  quantity: z.number().int().positive(),
  availableQty: z.number().int().nonnegative(),
});

export const StockReservedPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  reservationId: z.string(),
  expiresAt: z.string().datetime(),
  items: z.array(StockItemDeltaSchema),
});
export type StockReservedPayload = z.infer<typeof StockReservedPayloadSchema>;

export const StockReleasedPayloadSchema = z.object({
  orderId: ObjectIdStringSchema,
  reservationId: z.string().optional(),
  reason: z.string(),
  items: z.array(StockItemDeltaSchema),
});
export type StockReleasedPayload = z.infer<typeof StockReleasedPayloadSchema>;

export const ProductSyncPayloadSchema = z.object({
  productId: ObjectIdStringSchema,
  slug: z.string(),
  title: z.string(),
  price: z.number().nonnegative(),
  isPublished: z.boolean(),
  hasVariations: z.boolean(),
  inventory: z.number().int().nonnegative(),
  variants: z
    .array(
      z.object({
        variantId: ObjectIdStringSchema,
        sku: z.string().optional(),
        stock: z.number().int().nonnegative(),
        isActive: z.boolean().default(true),
      })
    )
    .default([]),
});
export type ProductSyncPayload = z.infer<typeof ProductSyncPayloadSchema>;

export const NotificationRequestedPayloadSchema = z.object({
  channel: z.enum(['email', 'push', 'telegram', 'sheets', 'sms', 'whatsapp']),
  template: z.string(),
  recipient: z.string(),
  userId: ObjectIdStringSchema.optional(),
  orderId: ObjectIdStringSchema.optional(),
  data: z.record(z.string(), z.unknown()),
});
export type NotificationRequestedPayload = z.infer<typeof NotificationRequestedPayloadSchema>;

export function getDlqName(queueName: string): string {
  return `${queueName}.dlq`;
}

export function getRetryQueueName(queueName: string): string {
  return `${queueName}.retry`;
}
