import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { jwtVerify } from 'jose';
import mongoose from 'mongoose';
import { createLogger } from '@toyhourse/logger';
import { loadAuthEnv } from './config/auth.env.js';
import { AuthService } from './auth/auth.service.js';

const testEnv = loadAuthEnv({
  NODE_ENV: 'test',
  PORT: '4001',
  MONGODB_URI: 'mongodb://localhost:27017/auth_db',
  JWT_SECRET: 'test-jwt-secret-that-is-over-32-chars-long',
  INTERNAL_SERVICE_SECRET: 'test-internal-secret-over-32-chars-long',
});

function createInMemoryAuthDeps() {
  const users: Array<Record<string, unknown>> = [];
  const outbox: Array<Record<string, unknown>> = [];

  const mockConn = {
    models: {
      AuthUser: {
        findOne: (filter: { email?: string }) => {
          const match = users.find((u) => u.email === filter.email);
          const wrapDoc = (doc: Record<string, unknown> | undefined) =>
            doc
              ? {
                  ...doc,
                  save: async function (this: Record<string, unknown>) {
                    const idx = users.findIndex((u) => u._id === doc._id);
                    if (idx >= 0) users[idx] = { ...this };
                  },
                }
              : null;
          return {
            select: async () => wrapDoc(match),
            lean: async () => (match ? { ...match } : null),
          };
        },
        findById: (id: string) => {
          const match = users.find((u) => String(u._id) === String(id));
          return {
            select: async () =>
              match
                ? {
                    ...match,
                    save: async function (this: Record<string, unknown>) {
                      const idx = users.findIndex((u) => u._id === match._id);
                      if (idx >= 0) users[idx] = { ...this };
                    },
                  }
                : null,
          };
        },
        create: async (data: Record<string, unknown>) => {
          const doc = { _id: new mongoose.Types.ObjectId(), ...data };
          users.push(doc);
          return doc;
        },
      },
      OutboxEvent: {
        create: async (data: Record<string, unknown>) => {
          outbox.push(data);
          return data;
        },
      },
    },
  } as unknown as mongoose.Connection;

  const logger = createLogger({ service: 'auth-service', sink: () => {} });
  const service = new AuthService(testEnv, logger, mockConn);
  return { service, users, outbox };
}

test('AuthService register locks role to customer and login returns verifiable JWT', async () => {
  const { service, users } = createInMemoryAuthDeps();

  const reg = await service.register({
    name: 'Test Customer',
    email: 'Buyer@Example.COM',
    password: 'StrongPassword123',
  });
  assert.equal(reg.success, true);
  assert.equal(reg.data.email, 'buyer@example.com');
  assert.equal(users[0]?.role, 'customer');

  const login = await service.mobileLogin({
    email: 'buyer@example.com',
    password: 'StrongPassword123',
  });
  assert.equal(login.success, true);

  const { payload } = await jwtVerify(
    login.data.token,
    new TextEncoder().encode(testEnv.JWT_SECRET)
  );
  assert.equal(payload.email, 'buyer@example.com');
  assert.equal(payload.role, 'customer');
});

test('AuthService forgotPassword prevents enumeration and queues outbox OTP reset', async () => {
  const { service, users, outbox } = createInMemoryAuthDeps();

  // Unknown email still returns generic success
  const unknownRes = await service.forgotPassword('nobody@example.com');
  assert.equal(unknownRes.success, true);
  assert.equal(outbox.length, 0);

  // Register real user
  await service.register({
    name: 'Reset User',
    email: 'reset@example.com',
    password: 'OldPassword123',
  });

  const knownRes = await service.forgotPassword('reset@example.com');
  assert.equal(knownRes.success, true);
  assert.equal(outbox.length, 1);

  const otp = String((outbox[0]?.payload as { data: { otp: string } }).data.otp);
  assert.equal(
    users[0]?.resetOtpHash,
    createHash('sha256').update(otp).digest('hex')
  );

  const verified = await service.verifyResetOtp('reset@example.com', otp);
  assert.equal(verified.success, true);

  const resetRes = await service.resetPassword(verified.resetToken, 'NewStrongPass99');
  assert.equal(resetRes.success, true);

  const passwordMatches = await bcrypt.compare(
    'NewStrongPass99',
    String(users[0]?.password)
  );
  assert.equal(passwordMatches, true);
});
