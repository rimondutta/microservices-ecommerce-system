import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import type { ConsumeMessage } from 'amqplib';
import { createLogger } from '@toyhourse/logger';
import { OutboxRelayWorker } from './outbox.relay.js';
import {
  dispatchConsumerMessage,
  type DispatchChannelAdapter,
  type EventPublisher,
} from './rabbitmq.client.js';
import type { ProcessedEventDoc } from './processed-event.schema.js';

const silentLogger = createLogger({ service: 'messaging-test', sink: () => {} });

test('OutboxRelayWorker publishes pending events with confirms and dead-letters persistent failures', async () => {
  const outboxDocs: Array<Record<string, unknown>> = [
    {
      _id: new mongoose.Types.ObjectId(),
      eventId: '11111111-1111-4111-8111-111111111111',
      eventType: 'ORDER_CREATED',
      version: '1.0',
      correlationId: 'corr-1',
      producer: 'order-service',
      payload: { orderId: '507f1f77bcf86cd799439011' },
      status: 'pending',
      attempts: 0,
      createdAt: new Date(),
    },
  ];

  const mockConn = {
    models: {
      OutboxEvent: {
        find: () => ({
          sort: () => ({
            limit: () => ({
              lean: async () =>
                outboxDocs.filter((d) => d.status === 'pending').map((d) => ({ ...d })),
            }),
          }),
        }),
        updateOne: async (
          filter: { _id: unknown },
          update: { $set?: Record<string, unknown> }
        ) => {
          const doc = outboxDocs.find((d) => String(d._id) === String(filter._id));
          if (doc && update.$set) Object.assign(doc, update.$set);
          return { modifiedCount: doc ? 1 : 0 };
        },
      },
    },
  } as unknown as mongoose.Connection;

  const publishedEvents: Array<Record<string, unknown>> = [];
  let shouldFail = false;

  const publisher: EventPublisher = {
    publishEvent: async (env) => {
      if (shouldFail) throw new Error('Broker unreachable');
      publishedEvents.push(env as unknown as Record<string, unknown>);
    },
  };

  const relay = new OutboxRelayWorker({
    mongoConn: mockConn,
    publisher,
    logger: silentLogger,
    serviceName: 'order-service',
    maxPublishAttempts: 2,
  });

  const ok = await relay.runOnce();
  assert.equal(ok.published, 1);
  assert.equal(ok.failed, 0);
  assert.equal(outboxDocs[0]?.status, 'published');
  assert.equal(publishedEvents.length, 1);

  // Add second event with failing broker -> attempts=1 stays pending, attempts=2 -> failed
  outboxDocs.push({
    _id: new mongoose.Types.ObjectId(),
    eventId: '22222222-2222-4222-8222-222222222222',
    eventType: 'PAYMENT_FAILED',
    version: '1.0',
    correlationId: 'corr-2',
    producer: 'payment-service',
    payload: { orderId: '507f1f77bcf86cd799439011' },
    status: 'pending',
    attempts: 0,
    createdAt: new Date(),
  });
  shouldFail = true;

  const fail1 = await relay.runOnce();
  assert.equal(fail1.failed, 1);
  assert.equal(outboxDocs[1]?.status, 'pending');
  assert.equal(outboxDocs[1]?.attempts, 1);

  const fail2 = await relay.runOnce();
  assert.equal(fail2.failed, 1);
  assert.equal(outboxDocs[1]?.status, 'failed');
  assert.equal(outboxDocs[1]?.attempts, 2);
});

test('dispatchConsumerMessage enforces idempotency, TTL retries, and DLQ nack on maxRetries', async () => {
  const processedStore: Array<{ eventId: string; consumerGroup: string }> = [];
  const processedModel = {
    findOne: (filter: { eventId: string; consumerGroup: string }) => ({
      select: () => ({
        lean: async () =>
          processedStore.find(
            (p) =>
              p.eventId === filter.eventId &&
              p.consumerGroup === filter.consumerGroup
          ) || null,
      }),
    }),
    create: async (doc: { eventId: string; consumerGroup: string }) => {
      processedStore.push(doc);
      return doc;
    },
  } as unknown as mongoose.Model<ProcessedEventDoc>;

  const acked: string[] = [];
  const nacked: Array<{ msg: string; requeue: boolean }> = [];
  const retried: Array<{ queue: string; retryHeader: number }> = [];

  const channel: DispatchChannelAdapter = {
    ack: (m) => acked.push(m.properties.messageId || 'msg'),
    nack: (m, _all, requeue) =>
      nacked.push({ msg: m.properties.messageId || 'msg', requeue }),
    sendToQueue: (queue, _content, opts) => {
      const headers = (opts?.headers as Record<string, unknown> | undefined) || {};
      retried.push({
        queue,
        retryHeader: Number(headers['x-retry-count'] ?? 0),
      });
      return true;
    },
  };

  const buildMsg = (eventId: string, retryCount = 0): ConsumeMessage =>
    ({
      content: Buffer.from(
        JSON.stringify({
          eventId,
          eventType: 'ORDER_CANCELLED',
          version: '1.0',
          occurredAt: new Date().toISOString(),
          correlationId: 'corr-xyz',
          producer: 'order-service',
          payload: { orderId: '507f1f77bcf86cd799439011' },
        })
      ),
      fields: {} as ConsumeMessage['fields'],
      properties: {
        messageId: eventId,
        headers: { 'x-retry-count': retryCount },
      } as unknown as ConsumeMessage['properties'],
    }) as ConsumeMessage;

  let handledCalls = 0;
  const r1 = await dispatchConsumerMessage({
    channel,
    msg: buildMsg('evt-ok-1'),
    queue: 'inventory.order.events',
    consumerGroup: 'inventory-service',
    handler: async () => {
      handledCalls += 1;
    },
    processedModel,
    logger: silentLogger,
    maxRetries: 2,
  });
  assert.equal(r1, 'acked');
  assert.equal(handledCalls, 1);

  // Duplicate delivery is skipped without re-invoking handler
  const rDup = await dispatchConsumerMessage({
    channel,
    msg: buildMsg('evt-ok-1'),
    queue: 'inventory.order.events',
    consumerGroup: 'inventory-service',
    handler: async () => {
      handledCalls += 1;
    },
    processedModel,
    logger: silentLogger,
    maxRetries: 2,
  });
  assert.equal(rDup, 'duplicate');
  assert.equal(handledCalls, 1);

  // Transient error retries via exponential delay queue
  const rRetry = await dispatchConsumerMessage({
    channel,
    msg: buildMsg('evt-fail-1', 0),
    queue: 'inventory.order.events',
    consumerGroup: 'inventory-service',
    handler: async () => {
      throw new Error('Temporary lock');
    },
    processedModel,
    logger: silentLogger,
    maxRetries: 2,
  });
  assert.equal(rRetry, 'retried');
  assert.equal(retried[0]?.queue, 'inventory.order.events.retry.1000ms');
  assert.equal(retried[0]?.retryHeader, 1);

  // Exceeding maxRetries dead-letters via nack(false, false)
  const rDlq = await dispatchConsumerMessage({
    channel,
    msg: buildMsg('evt-fail-1', 2),
    queue: 'inventory.order.events',
    consumerGroup: 'inventory-service',
    handler: async () => {
      throw new Error('Permanent failure');
    },
    processedModel,
    logger: silentLogger,
    maxRetries: 2,
  });
  assert.equal(rDlq, 'dlq');
  assert.equal(nacked.length, 1);
  assert.equal(nacked[0]?.requeue, false);
});
