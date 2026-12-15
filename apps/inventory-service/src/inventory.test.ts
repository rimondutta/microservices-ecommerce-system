import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { ConflictException } from '@nestjs/common';
import { createLogger } from '@toyhourse/logger';
import { loadInventoryEnv } from './config/inventory.env.js';
import { InventoryService } from './inventory/inventory.service.js';

const testEnv = loadInventoryEnv({
  NODE_ENV: 'test',
  PORT: '4004',
  MONGODB_URI: 'mongodb://localhost:27017/inventory_db',
  INTERNAL_SERVICE_SECRET: 'test-internal-secret-over-32-chars-long',
});

function createInMemoryInventoryDeps() {
  const stockItems = [
    {
      _id: new mongoose.Types.ObjectId(),
      productId: '507f1f77bcf86cd799439011',
      variantId: null as string | null,
      sku: 'TRAIN-01',
      availableQty: 1,
      reservedQty: 0,
      soldCount: 0,
      isActive: true,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      productId: '507f1f77bcf86cd799439012',
      variantId: null as string | null,
      sku: 'DOLL-01',
      availableQty: 0,
      reservedQty: 0,
      soldCount: 0,
      isActive: true,
    },
  ];
  const reservations: Array<Record<string, unknown>> = [];
  const outbox: Array<Record<string, unknown>> = [];

  const mockConn = {
    models: {
      StockItem: {
        findOne: (filter: Record<string, unknown>) => ({
          lean: async () =>
            stockItems.find(
              (s) =>
                s.productId === filter.productId &&
                s.variantId === (filter.variantId ?? null) &&
                s.isActive === true
            ) || null,
        }),
        findOneAndUpdate: async (
          filter: Record<string, unknown>,
          update: { $inc?: Record<string, number> }
        ) => {
          const item = stockItems.find((s) => {
            if (s.productId !== filter.productId) return false;
            if (s.variantId !== (filter.variantId ?? null)) return false;
            if (filter.isActive !== undefined && s.isActive !== filter.isActive) return false;
            const minQty = (filter.availableQty as { $gte?: number } | undefined)?.$gte;
            if (minQty !== undefined && s.availableQty < minQty) return false;
            return true;
          });
          if (!item) return null;
          if (update.$inc) {
            item.availableQty += update.$inc.availableQty ?? 0;
            item.reservedQty += update.$inc.reservedQty ?? 0;
            item.soldCount += update.$inc.soldCount ?? 0;
          }
          return { ...item };
        },
        updateOne: async (
          filter: Record<string, unknown>,
          update: { $inc?: Record<string, number> }
        ) => {
          const item = stockItems.find(
            (s) =>
              s.productId === filter.productId &&
              s.variantId === (filter.variantId ?? null)
          );
          if (item && update.$inc) {
            item.availableQty += update.$inc.availableQty ?? 0;
            item.reservedQty += update.$inc.reservedQty ?? 0;
            item.soldCount += update.$inc.soldCount ?? 0;
          }
          return { modifiedCount: item ? 1 : 0 };
        },
      },
      StockReservation: {
        findOne: (filter: Record<string, unknown>) => ({
          lean: async () => {
            if (Array.isArray(filter.$or)) {
              const conds = filter.$or as Array<{ orderId?: string; idempotencyKey?: string }>;
              return (
                reservations.find((r) =>
                  conds.some(
                    (c) =>
                      (c.orderId && r.orderId === c.orderId) ||
                      (c.idempotencyKey && r.idempotencyKey === c.idempotencyKey)
                  )
                ) || null
              );
            }
            return reservations.find((r) => r.orderId === filter.orderId) || null;
          },
        }),
        create: async (doc: Record<string, unknown>) => {
          const created = { _id: new mongoose.Types.ObjectId(), ...doc };
          reservations.push(created);
          return created;
        },
        findOneAndUpdate: async (
          filter: Record<string, unknown>,
          update: { $set?: Record<string, unknown> }
        ) => {
          const r = reservations.find((res) => {
            if (res.orderId !== filter.orderId) return false;
            const st = filter.status as string | { $in: string[] } | undefined;
            if (typeof st === 'string' && res.status !== st) return false;
            if (typeof st === 'object' && st.$in && !st.$in.includes(String(res.status))) {
              return false;
            }
            return true;
          });
          if (!r) return null;
          const snapshot = { ...r };
          if (update.$set) {
            Object.assign(r, update.$set);
          }
          return snapshot;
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

  const logger = createLogger({ service: 'inventory-service', sink: () => {} });
  const service = new InventoryService(testEnv, logger, mockConn);
  return { service, stockItems, reservations, outbox };
}

test('InventoryService prevents overselling, supports idempotency, rolls back multi-item failure, and releases stock', async () => {
  const { service, stockItems, outbox } = createInMemoryInventoryDeps();

  // Multi-item where second item has 0 stock must rollback first item cleanly
  await assert.rejects(
    () =>
      service.reserveStock({
        orderId: '507f1f77bcf86cd799439099',
        idempotencyKey: 'idem-fail-1234',
        items: [
          { productId: '507f1f77bcf86cd799439011', quantity: 1 },
          { productId: '507f1f77bcf86cd799439012', quantity: 1 },
        ],
      }),
    ConflictException
  );
  assert.equal(stockItems[0]!.availableQty, 1);
  assert.equal(stockItems[0]!.reservedQty, 0);

  // First buyer reserves the 1 available item
  const res1 = await service.reserveStock({
    orderId: '507f1f77bcf86cd7994390aa',
    idempotencyKey: 'idem-order-aa',
    items: [{ productId: '507f1f77bcf86cd799439011', quantity: 1 }],
  });
  assert.equal(res1.success, true);
  assert.equal(res1.idempotent, false);
  assert.equal(stockItems[0]!.availableQty, 0);
  assert.equal(stockItems[0]!.reservedQty, 1);

  // Retry with same idempotencyKey returns idempotent success without touching stock
  const replay = await service.reserveStock({
    orderId: '507f1f77bcf86cd7994390aa',
    idempotencyKey: 'idem-order-aa',
    items: [{ productId: '507f1f77bcf86cd799439011', quantity: 1 }],
  });
  assert.equal(replay.idempotent, true);

  // Competing second buyer fails with 409 Conflict
  await assert.rejects(
    () =>
      service.reserveStock({
        orderId: '507f1f77bcf86cd7994390bb',
        idempotencyKey: 'idem-order-bb',
        items: [{ productId: '507f1f77bcf86cd799439011', quantity: 1 }],
      }),
    ConflictException
  );

  // Compensation release restores availableQty to 1
  const release = await service.releaseReservation(
    '507f1f77bcf86cd7994390aa',
    'payment_failed'
  );
  assert.equal(release.released, true);
  assert.equal(stockItems[0]!.availableQty, 1);
  assert.equal(stockItems[0]!.reservedQty, 0);
  assert.equal(outbox.some((e) => e.eventType === 'STOCK_RELEASED'), true);
});
