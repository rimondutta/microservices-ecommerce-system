import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { BadRequestException } from '@nestjs/common';
import { createLogger } from '@toyhourse/logger';
import { PromotionService } from './promotions/promotion.service.js';

function createInMemoryPromotionDeps() {
  const coupons: Array<Record<string, unknown>> = [
    {
      _id: new mongoose.Types.ObjectId(),
      code: 'TOY20',
      discountType: 'percentage',
      discountValue: 20,
      minOrderAmount: 500,
      maxUses: 1,
      usedCount: 0,
      isActive: true,
      expiresAt: null,
    },
  ];

  const mockConn = {
    models: {
      Coupon: {
        findOne: (filter: { code: string }) => ({
          lean: async () => coupons.find((c) => c.code === filter.code) || null,
        }),
        findOneAndUpdate: (
          filter: { _id: unknown },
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
          if (c && Number(c.usedCount) > 0 && update.$inc?.usedCount) {
            c.usedCount = Math.max(0, Number(c.usedCount) + update.$inc.usedCount);
            return { modifiedCount: 1 };
          }
          return { modifiedCount: 0 };
        },
      },
    },
  } as unknown as mongoose.Connection;

  const logger = createLogger({ service: 'promotion-service', sink: () => {} });
  return { service: new PromotionService(logger, mockConn), coupons };
}

test('PromotionService validates discounts, enforces atomic maxUses limit, and compensates on release', async () => {
  const { service, coupons } = createInMemoryPromotionDeps();

  const val = await service.validateCoupon('toy20', 1000);
  assert.equal(val.valid, true);
  assert.equal(val.discountAmount, 200);

  const claim1 = await service.claimCouponUsage('toy20', 1000);
  assert.equal(claim1.claimed, true);
  assert.equal(coupons[0]?.usedCount, 1);

  // Second claim must fail once maxUses (1) is exhausted
  await assert.rejects(
    () => service.claimCouponUsage('TOY20', 1000),
    BadRequestException
  );

  // Release restores eligibility
  const rel = await service.releaseCouponUsage('TOY20');
  assert.equal(rel.released, true);
  assert.equal(coupons[0]?.usedCount, 0);
});
