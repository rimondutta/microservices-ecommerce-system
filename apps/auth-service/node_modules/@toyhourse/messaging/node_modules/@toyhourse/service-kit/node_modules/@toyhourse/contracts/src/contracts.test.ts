import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CreateOrderRequestSchema,
  EventEnvelopeSchema,
  OrderCreatedPayloadSchema,
  ReserveInventoryRequestSchema,
  getDlqName,
  getRetryQueueName,
} from './index.js';

test('CreateOrderRequestSchema validates valid checkout payload', () => {
  const parsed = CreateOrderRequestSchema.safeParse({
    customerName: 'Ariana Rahman',
    customerEmail: 'ariana@example.com',
    items: [{ productId: '507f1f77bcf86cd799439011', quantity: 2 }],
    shippingAddress: {
      phone: '+8801712345678',
      addressLine1: 'House 12, Road 4, Banani',
      city: 'Dhaka',
    },
    paymentMethod: 'cod',
    shippingZone: 'inside_dhaka',
  });
  assert.equal(parsed.success, true);
});

test('ReserveInventoryRequestSchema rejects non-ObjectId productId', () => {
  const parsed = ReserveInventoryRequestSchema.safeParse({
    orderId: '507f1f77bcf86cd799439011',
    idempotencyKey: 'idem-12345678',
    items: [{ productId: 'not-an-object-id', quantity: 1 }],
  });
  assert.equal(parsed.success, false);
});

test('EventEnvelopeSchema validates ORDER_CREATED envelope and queue names', () => {
  const schema = EventEnvelopeSchema(OrderCreatedPayloadSchema);
  const res = schema.safeParse({
    eventId: '11111111-1111-4111-8111-111111111111',
    eventType: 'ORDER_CREATED',
    version: '1.0',
    occurredAt: '2026-12-12T10:00:00.000Z',
    correlationId: 'corr-12345',
    producer: 'order-service',
    payload: {
      orderId: '507f1f77bcf86cd799439011',
      customerName: 'Ariana',
      paymentMethod: 'cod',
      totalAmount: 1200,
      shippingCost: 70,
      items: [
        {
          productId: '507f1f77bcf86cd799439012',
          title: 'Wooden Train',
          quantity: 1,
          price: 1130,
        },
      ],
    },
  });
  assert.equal(res.success, true);
  assert.equal(getRetryQueueName('notification.orders'), 'notification.orders.retry');
  assert.equal(getDlqName('notification.orders'), 'notification.orders.dlq');
});
