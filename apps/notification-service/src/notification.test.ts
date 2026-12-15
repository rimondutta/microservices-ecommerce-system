import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { DomainEventType } from '@toyhourse/contracts';
import { createLogger } from '@toyhourse/logger';
import { loadNotificationEnv } from './config/notification.env.js';
import type { NotificationDispatcher } from './notifications/notification.dispatcher.js';
import { NotificationService } from './notifications/notification.service.js';

const testEnv = loadNotificationEnv({
  NODE_ENV: 'test',
  PORT: '4008',
  MONGODB_URI: 'mongodb://localhost:27017/notifications_db',
  INTERNAL_SERVICE_SECRET: 'test-internal-secret-over-32-chars-long',
  USER_SERVICE_URL: 'http://localhost:4002',
});

function createInMemoryNotificationDeps() {
  const inbox: Array<Record<string, unknown>> = [];
  const logs: Array<Record<string, unknown>> = [];
  const sent = {
    emails: [] as Array<{ to: string; subject: string }>,
    pushes: [] as Array<{ tokens: string[]; title: string }>,
    telegrams: [] as string[],
  };

  const dispatcher: NotificationDispatcher = {
    sendEmail: async ({ to, subject }) => {
      sent.emails.push({ to, subject });
      return true;
    },
    sendPush: async ({ tokens, title }) => {
      sent.pushes.push({ tokens, title });
      return tokens.length > 0;
    },
    sendTelegram: async (text) => {
      sent.telegrams.push(text);
      return true;
    },
    fetchUserPushProfile: async () => ({
      tokens: ['ExponentPushToken[user123]'],
      email: 'buyer@example.com',
      name: 'Buyer',
    }),
  };

  const mockConn = {
    models: {
      Notification: {
        create: async (doc: Record<string, unknown>) => {
          const created = {
            _id: new mongoose.Types.ObjectId(),
            createdAt: new Date(),
            ...doc,
          };
          inbox.push(created);
          return created;
        },
        find: (filter: { user: unknown }) => ({
          sort: () => ({
            skip: () => ({
              limit: () => ({
                lean: async () =>
                  inbox.filter((n) => String(n.user) === String(filter.user)),
              }),
            }),
          }),
        }),
        countDocuments: async (filter: { user: unknown; read?: boolean }) =>
          inbox.filter(
            (n) =>
              String(n.user) === String(filter.user) &&
              (filter.read === undefined || n.read === filter.read)
          ).length,
        updateMany: async () => ({ modifiedCount: 1 }),
        findOneAndUpdate: () => ({
          lean: async () => null,
        }),
      },
      NotificationDeliveryLog: {
        findOne: (filter: { eventId: string; channel: string }) => ({
          lean: async () =>
            logs.find(
              (l) => l.eventId === filter.eventId && l.channel === filter.channel
            ) || null,
        }),
        create: async (doc: Record<string, unknown>) => {
          logs.push(doc);
          return doc;
        },
      },
    },
  } as unknown as mongoose.Connection;

  const logger = createLogger({ service: 'notification-service', sink: () => {} });
  const service = new NotificationService(testEnv, logger, mockConn, dispatcher);
  return { service, inbox, logs, sent };
}

test('NotificationService dispatches inbox, push, email, and telegram idempotently for ORDER_CREATED and OTP requests', async () => {
  const { service, inbox, sent } = createInMemoryNotificationDeps();
  const userId = '507f1f77bcf86cd799439011';
  const orderId = '507f1f77bcf86cd799439055';

  const orderEvent = {
    eventId: 'evt-order-created-1',
    eventType: DomainEventType.ORDER_CREATED,
    version: '1.0' as const,
    occurredAt: new Date().toISOString(),
    correlationId: 'corr-101',
    producer: 'order-service',
    payload: {
      orderId,
      userId,
      customerName: 'Buyer',
      customerEmail: 'buyer@example.com',
      totalAmount: 1470,
    },
  };

  await service.handleDomainEvent(orderEvent);
  assert.equal(inbox.length, 1);
  assert.equal(sent.pushes.length, 1);
  assert.equal(sent.emails.length, 1);
  assert.equal(sent.telegrams.length, 1);

  // Replaying exact eventId must not duplicate deliveries
  await service.handleDomainEvent(orderEvent);
  assert.equal(inbox.length, 1);
  assert.equal(sent.pushes.length, 1);
  assert.equal(sent.emails.length, 1);
  assert.equal(sent.telegrams.length, 1);

  const unread = await service.getUnreadCount(userId);
  assert.equal(unread.count, 1);

  await service.handleDomainEvent({
    eventId: 'evt-otp-1',
    eventType: DomainEventType.NOTIFICATION_REQUESTED,
    version: '1.0',
    occurredAt: new Date().toISOString(),
    correlationId: 'corr-otp',
    producer: 'auth-service',
    payload: {
      channel: 'email',
      template: 'password_reset_otp',
      recipient: 'buyer@example.com',
      data: { otp: '123456', expiresInMinutes: 10 },
    },
  });
  assert.equal(sent.emails.length, 2);
});
