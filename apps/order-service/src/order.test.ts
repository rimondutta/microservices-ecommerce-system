import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { createLogger } from '@toyhourse/logger';
import { loadOrderEnv } from './config/order.env.js';
import type { OrderDownstreamGateway } from './orders/downstream.client.js';
import { OrderService } from './orders/order.service.js';
import {
  calculateShippingCost,
  evaluateCouponDiscount,
  getCourierTrackingUrl,
  getTrackingSteps,
  maskAddress,
  maskEmail,
  maskPhone,
  resolveAuthoritativeItems,
} from './orders/pricing.helper.js';

const testEnv = loadOrderEnv({
  NODE_ENV: 'test',
  PORT: '4005',
  MONGODB_URI: 'mongodb://localhost:27017/orders_db',
  INTERNAL_SERVICE_SECRET: 'test-internal-secret-over-32-chars-long',
  CATALOG_SERVICE_URL: 'http://localhost:4003',
  INVENTORY_SERVICE_URL: 'http://localhost:4004',
});

function createInMemoryOrderDeps(options: { failOrderCreate?: boolean } = {}) {
  const orders: Array<Record<string, unknown>> = [];
  const counters = new Map<string, number>();
  const idempotency = new Map<string, mongoose.Types.ObjectId>();
  const coupons: Array<Record<string, unknown>> = [
    {
      _id: new mongoose.Types.ObjectId(),
      code: 'TOY10',
      discountType: 'percentage',
      discountValue: 10,
      minOrderAmount: 500,
      maxUses: 1,
      usedCount: 0,
      isActive: true,
      expiresAt: null,
    },
  ];
  const outbox: Array<Record<string, unknown>> = [];
  const downstreamCalls = {
    reserve: [] as string[],
    commit: [] as string[],
    release: [] as Array<{ orderId: string; reason: string }>,
  };

  const downstream: OrderDownstreamGateway = {
    fetchCatalogProducts: async (productIds) => {
      const map = new Map();
      for (const id of productIds) {
        map.set(id, {
          _id: id,
          title: 'Wooden Train Set',
          price: 1500,
          images: ['https://example.com/train.png'],
          inventory: 5,
          isFreeShipping: false,
          hasVariations: false,
          variants: [],
        });
      }
      return map;
    },
    reserveInventory: async (req) => {
      downstreamCalls.reserve.push(req.orderId);
      return {
        success: true,
        idempotent: false,
        reservationId: 'res-1',
        orderId: req.orderId,
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      };
    },
    commitInventory: async (orderId) => {
      downstreamCalls.commit.push(orderId);
      return { success: true };
    },
    releaseInventory: async (orderId, reason) => {
      downstreamCalls.release.push({ orderId, reason });
      return { success: true };
    },
  };

  const wrapDoc = (doc: Record<string, unknown>) => ({
    ...doc,
    toObject: () => ({ ...doc }),
  });

  const stripSelect = (doc: Record<string, unknown> | null) => {
    if (!doc) return null;
    const copy = { ...doc };
    delete copy.guestAccessTokenHash;
    return copy;
  };

  const mockConn = {
    models: {
      Order: {
        create: async (doc: Record<string, unknown>) => {
          if (options.failOrderCreate) {
            throw new Error('Simulated DB write failure');
          }
          const created = {
            ...doc,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          orders.push(created);
          return wrapDoc(created);
        },
        findById: (id: unknown) => ({
          select: () => ({
            lean: async () =>
              stripSelect(orders.find((o) => String(o._id) === String(id)) || null),
          }),
          lean: async () => {
            const found = orders.find((o) => String(o._id) === String(id));
            return found ? { ...found } : null;
          },
        }),
        findByIdAndUpdate: (
          id: unknown,
          update: {
            $set?: Record<string, unknown>;
            $push?: { timeline?: { $each?: unknown[] } | Record<string, unknown> };
          }
        ) => ({
          select: () => ({
            lean: async () => {
              const order = orders.find((o) => String(o._id) === String(id));
              if (!order) return null;
              if (update.$set) Object.assign(order, update.$set);
              if (update.$push?.timeline) {
                const tl = (order.timeline as unknown[]) || [];
                const pushVal = update.$push.timeline;
                if ('$each' in pushVal && Array.isArray(pushVal.$each)) {
                  tl.push(...pushVal.$each);
                } else {
                  tl.push(pushVal);
                }
                order.timeline = tl;
              }
              return stripSelect(order);
            },
          }),
        }),
        deleteOne: async (filter: { _id: unknown }) => {
          const idx = orders.findIndex((o) => String(o._id) === String(filter._id));
          if (idx >= 0) orders.splice(idx, 1);
          return { deletedCount: idx >= 0 ? 1 : 0 };
        },
      },
      Counter: {
        findOneAndUpdate: (filter: { _id: string }) => ({
          lean: async () => {
            const next = (counters.get(filter._id) ?? 0) + 1;
            counters.set(filter._id, next);
            return { _id: filter._id, seq: next };
          },
        }),
      },
      Coupon: {
        findOne: (filter: { code: string }) => ({
          lean: async () => coupons.find((c) => c.code === filter.code) || null,
        }),
        findOneAndUpdate: (
          filter: { _id: mongoose.Types.ObjectId; isActive?: boolean },
          update: { $inc?: { usedCount?: number } }
        ) => ({
          lean: async () => {
            const c = coupons.find(
              (item) =>
                String(item._id) === String(filter._id) &&
                item.isActive === true &&
                (Number(item.maxUses) === 0 ||
                  Number(item.usedCount) < Number(item.maxUses))
            );
            if (!c) return null;
            if (update.$inc?.usedCount) {
              c.usedCount = Number(c.usedCount) + update.$inc.usedCount;
            }
            return { ...c };
          },
        }),
        updateOne: async (
          filter: { code: string },
          update: { $inc?: { usedCount?: number } }
        ) => {
          const c = coupons.find((item) => item.code === filter.code);
          if (c && update.$inc?.usedCount) {
            c.usedCount = Math.max(0, Number(c.usedCount) + update.$inc.usedCount);
          }
          return { modifiedCount: c ? 1 : 0 };
        },
      },
      Settings: {
        findOne: () => ({
          lean: async () => ({
            key: 'global',
            shipping: {
              insideDhakaRate: 120,
              outsideDhakaRate: 150,
              freeShippingEnabled: true,
              freeShippingMinOrder: 3000,
              freeShippingZone: 'all',
            },
            couriers: [],
          }),
        }),
      },
      IdempotencyRecord: {
        findOne: (filter: { key: string }) => ({
          lean: async () => {
            const orderId = idempotency.get(filter.key);
            return orderId ? { key: filter.key, orderId } : null;
          },
        }),
        create: async (doc: { key: string; orderId: mongoose.Types.ObjectId }) => {
          idempotency.set(doc.key, doc.orderId);
          return doc;
        },
      },
      OutboxEvent: {
        create: async (doc: Record<string, unknown>) => {
          outbox.push(doc);
          return doc;
        },
      },
    },
  } as unknown as mongoose.Connection;

  const logger = createLogger({ service: 'order-service', sink: () => {} });
  const service = new OrderService(testEnv, logger, mockConn, downstream);
  return { service, orders, coupons, outbox, downstreamCalls };
}

test('pricing helpers compute authoritative totals, shipping, coupons, and masked tracking PII', () => {
  const catalog = new Map([
    [
      '507f1f77bcf86cd799439011',
      {
        _id: '507f1f77bcf86cd799439011',
        title: 'LEGO Classic',
        price: 2000,
        images: ['img.png'],
        isFreeShipping: false,
        variants: [{ _id: '507f1f77bcf86cd799439022', price: 2400 }],
      },
    ],
  ]);

  const resolved = resolveAuthoritativeItems(
    [
      {
        productId: '507f1f77bcf86cd799439011',
        variantId: '507f1f77bcf86cd799439022',
        quantity: 2,
      },
    ],
    catalog
  );
  assert.equal(resolved.subtotal, 4800);
  assert.equal(
    calculateShippingCost({
      subtotal: resolved.subtotal,
      shippingZone: 'outside_dhaka',
      allItemsFreeShipping: false,
      settings: { freeShippingEnabled: true, freeShippingMinOrder: 3000 },
    }),
    0
  );

  const disc = evaluateCouponDiscount(
    {
      code: 'SAVE10',
      discountType: 'percentage',
      discountValue: 10,
      minOrderAmount: 1000,
      maxUses: 5,
      usedCount: 2,
      isActive: true,
    },
    4800
  );
  assert.equal(disc.valid, true);
  if (disc.valid) assert.equal(disc.discountAmount, 480);

  assert.equal(maskEmail('alice@example.com').startsWith('al'), true);
  assert.equal(maskPhone('01712345678').endsWith('678'), true);
  assert.equal(maskAddress('House 12, Road 4').endsWith('***'), true);
  assert.equal(
    getCourierTrackingUrl('Steadfast', 'SF12345'),
    'https://steadfast.com.bd/t/SF12345'
  );
  const steps = getTrackingSteps('shipped');
  assert.equal(steps.length, 5);
  assert.equal(steps[2]?.current, true);
});

test('OrderService creates COD order with server pricing, commits inventory, supports idempotency, and releases on admin cancel', async () => {
  const { service, coupons, outbox, downstreamCalls } = createInMemoryOrderDeps();

  const res = await service.createStoreOrder(
    {
      customerName: 'Rimon Dutta',
      customerEmail: 'rimon@example.com',
      items: [{ productId: '507f1f77bcf86cd799439011', quantity: 1 }],
      shippingAddress: {
        phone: '01712345678',
        addressLine1: 'House 12 Banani',
        city: 'Dhaka',
      },
      paymentMethod: 'cod',
      shippingZone: 'inside_dhaka',
      couponCode: 'TOY10',
    },
    { idempotencyKey: 'checkout-key-001' }
  );

  assert.equal(res.success, true);
  assert.equal(res.idempotent, false);
  // 1500 - 150 (10%) + 120 (inside dhaka) = 1470
  assert.equal(res.order.totalAmount, 1470);
  assert.equal(res.order.discountAmount, 150);
  assert.equal(res.order.shippingCost, 120);
  assert.match(String(res.invoiceNumber), /^INV-\d{4}-00001$/);
  assert.equal(coupons[0]?.usedCount, 1);
  assert.equal(downstreamCalls.reserve.length, 1);
  assert.equal(downstreamCalls.commit.length, 1);
  assert.equal(outbox[0]?.eventType, 'ORDER_CREATED');

  // Replay with same idempotency key must not re-reserve or double-charge coupon
  const replay = await service.createStoreOrder(
    {
      customerName: 'Rimon Dutta',
      items: [{ productId: '507f1f77bcf86cd799439011', quantity: 1 }],
      shippingAddress: {
        phone: '01712345678',
        addressLine1: 'House 12 Banani',
        city: 'Dhaka',
      },
      paymentMethod: 'cod',
    },
    { idempotencyKey: 'checkout-key-001' }
  );
  assert.equal(replay.idempotent, true);
  assert.equal(replay.orderId, res.orderId);
  assert.equal(downstreamCalls.reserve.length, 1);

  // Admin cancelling the order releases inventory and queues ORDER_CANCELLED
  await service.updateAdminOrder(res.orderId, {
    fulfillmentStatus: 'cancelled',
    timelineNote: 'Customer requested cancellation',
  });
  assert.equal(downstreamCalls.release.length, 1);
  assert.equal(downstreamCalls.release[0]?.reason, 'admin_cancelled');
  assert.equal(outbox[outbox.length - 1]?.eventType, 'ORDER_CANCELLED');
});

test('OrderService compensates coupon and inventory reservation if order persistence fails', async () => {
  const { service, coupons, downstreamCalls } = createInMemoryOrderDeps({
    failOrderCreate: true,
  });

  await assert.rejects(
    () =>
      service.createStoreOrder({
        customerName: 'Rimon Dutta',
        items: [{ productId: '507f1f77bcf86cd799439011', quantity: 1 }],
        shippingAddress: {
          phone: '01712345678',
          addressLine1: 'House 12 Banani',
          city: 'Dhaka',
        },
        paymentMethod: 'card',
        shippingZone: 'inside_dhaka',
        couponCode: 'TOY10',
      }),
    /Simulated DB write failure/
  );

  // Compensation rolled back coupon claim and released stock reservation
  assert.equal(coupons[0]?.usedCount, 0);
  assert.equal(downstreamCalls.reserve.length, 1);
  assert.equal(downstreamCalls.release.length, 1);
  assert.equal(downstreamCalls.release[0]?.reason, 'order_creation_failed');
});
