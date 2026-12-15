import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { ForbiddenException } from '@nestjs/common';
import { createLogger } from '@toyhourse/logger';
import { UserService } from './users/user.service.js';

function createInMemoryUserDeps() {
  const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
  const profiles: Array<Record<string, unknown>> = [
    {
      _id: userId,
      name: 'Rimon',
      email: 'rimon@example.com',
      role: 'customer',
      addresses: [],
      expoPushTokens: [],
      wishlistProductIds: [],
      ordersCount: 0,
      totalSpent: 0,
      createdAt: new Date(),
    },
  ];

  const mockConn = {
    models: {
      UserProfile: {
        findById: (id: unknown) => ({
          select: () => ({
            lean: async () =>
              profiles.find((p) => String(p._id) === String(id)) || null,
          }),
          lean: async () =>
            profiles.find((p) => String(p._id) === String(id)) || null,
        }),
        findOneAndUpdate: (filter: { _id: unknown }) => ({
          lean: async () =>
            profiles.find((p) => String(p._id) === String(filter._id)) || null,
        }),
        updateOne: async (
          filter: { _id: unknown },
          update: {
            $addToSet?: Record<string, string>;
            $set?: Record<string, unknown>;
            $inc?: Record<string, number>;
            $max?: Record<string, Date>;
          }
        ) => {
          const p = profiles.find((u) => String(u._id) === String(filter._id));
          if (!p) return { modifiedCount: 0 };
          if (update.$addToSet?.expoPushTokens) {
            const list = p.expoPushTokens as string[];
            if (!list.includes(update.$addToSet.expoPushTokens)) {
              list.push(update.$addToSet.expoPushTokens);
            }
          }
          if (update.$set) Object.assign(p, update.$set);
          if (update.$inc) {
            p.ordersCount = Number(p.ordersCount) + (update.$inc.ordersCount ?? 0);
            p.totalSpent = Number(p.totalSpent) + (update.$inc.totalSpent ?? 0);
          }
          if (update.$max?.lastOrderDate) {
            p.lastOrderDate = update.$max.lastOrderDate;
          }
          return { modifiedCount: 1 };
        },
        findByIdAndUpdate: (
          id: unknown,
          update: {
            $set?: Record<string, unknown>;
            $push?: { addresses?: Record<string, unknown> };
            $addToSet?: { wishlistProductIds?: string };
            $pull?: { wishlistProductIds?: string };
          }
        ) => ({
          select: () => ({
            lean: async () => {
              const p = profiles.find((u) => String(u._id) === String(id));
              if (!p) return null;
              if (update.$set) Object.assign(p, update.$set);
              if (update.$push?.addresses) {
                (p.addresses as unknown[]).push(update.$push.addresses);
              }
              if (update.$addToSet?.wishlistProductIds) {
                const w = p.wishlistProductIds as string[];
                if (!w.includes(update.$addToSet.wishlistProductIds)) {
                  w.push(update.$addToSet.wishlistProductIds);
                }
              }
              if (update.$pull?.wishlistProductIds) {
                p.wishlistProductIds = (p.wishlistProductIds as string[]).filter(
                  (pid) => pid !== update.$pull?.wishlistProductIds
                );
              }
              return { ...p };
            },
          }),
          lean: async () => {
            const p = profiles.find((u) => String(u._id) === String(id));
            if (!p) return null;
            if (update.$set) Object.assign(p, update.$set);
            return { ...p };
          },
        }),
        deleteOne: async (filter: { _id: unknown }) => {
          const idx = profiles.findIndex((u) => String(u._id) === String(filter._id));
          if (idx >= 0) profiles.splice(idx, 1);
          return { deletedCount: idx >= 0 ? 1 : 0 };
        },
      },
    },
  } as unknown as mongoose.Connection;

  const logger = createLogger({ service: 'user-service', sink: () => {} });
  return {
    service: new UserService(logger, mockConn),
    profiles,
    userId: String(userId),
  };
}

test('UserService manages addresses, push tokens, wishlist, order stats projection, and customer deletion RBAC', async () => {
  const { service, profiles, userId } = createInMemoryUserDeps();

  const addrRes = await service.addAddress(userId, {
    label: 'Office',
    fullName: 'Rimon Dutta',
    streetAddress: 'Road 11 Banani',
    city: 'Dhaka',
    isDefault: true,
  });
  assert.equal(addrRes.addresses.length, 1);

  await assert.rejects(
    () => service.registerPushToken(userId, 'not-an-expo-token'),
    /Invalid Expo push token/
  );
  await service.registerPushToken(userId, 'ExponentPushToken[abc123XYZ]');
  const tokens = await service.getInternalPushTokens(userId);
  assert.deepEqual(tokens.tokens, ['ExponentPushToken[abc123XYZ]']);

  const wl = await service.addToWishlist(userId, '507f1f77bcf86cd799439022');
  assert.deepEqual(wl.productIds, ['507f1f77bcf86cd799439022']);

  await service.projectOrderStatsFromEvent({
    userId,
    totalAmount: 1470,
    occurredAt: new Date().toISOString(),
  });
  assert.equal(profiles[0]?.ordersCount, 1);
  assert.equal(profiles[0]?.totalSpent, 1470);

  await assert.rejects(
    () => service.deleteCustomer(userId, 'manager'),
    ForbiddenException
  );
  const del = await service.deleteCustomer(userId, 'admin');
  assert.equal(del.success, true);
  assert.equal(profiles.length, 0);
});
