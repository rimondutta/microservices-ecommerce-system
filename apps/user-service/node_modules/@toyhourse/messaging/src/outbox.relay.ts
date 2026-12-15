import type { Connection, Model } from 'mongoose';
import type { DomainEventEnvelope, DomainEventName } from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getOutboxModel, type OutboxEventDoc } from '@toyhourse/service-kit';
import type { EventPublisher } from './rabbitmq.client.js';

export interface OutboxRelayOptions {
  mongoConn: Connection;
  publisher: EventPublisher;
  logger: StructuredLogger;
  serviceName: string;
  pollIntervalMs?: number;
  batchSize?: number;
  maxPublishAttempts?: number;
  enabled?: boolean;
}

/**
 * Polls pending OutboxEvent documents in the service's MongoDB database
 * and publishes them with RabbitMQ publisher confirms before marking `published`.
 */
export class OutboxRelayWorker {
  private readonly outboxModel: Model<OutboxEventDoc>;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private inFlight = false;

  constructor(private readonly options: OutboxRelayOptions) {
    this.outboxModel = getOutboxModel(options.mongoConn);
  }

  start(): void {
    if (this.options.enabled === false || this.running) return;
    this.running = true;
    const interval = this.options.pollIntervalMs ?? 1500;
    this.timer = setInterval(() => {
      this.runOnce().catch((err) => {
        this.options.logger.warn('Outbox relay tick failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, interval);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runOnce(): Promise<{ published: number; failed: number }> {
    if (this.inFlight) return { published: 0, failed: 0 };
    this.inFlight = true;

    let published = 0;
    let failed = 0;
    const batchSize = this.options.batchSize ?? 25;
    const maxAttempts = this.options.maxPublishAttempts ?? 10;

    try {
      const pending = await this.outboxModel
        .find({ status: 'pending' })
        .sort({ createdAt: 1 })
        .limit(batchSize)
        .lean();

      for (const record of pending) {
        const envelope: DomainEventEnvelope<Record<string, unknown>> = {
          eventId: record.eventId,
          eventType: record.eventType as DomainEventName,
          version: '1.0',
          occurredAt: (record.createdAt instanceof Date
            ? record.createdAt
            : new Date()
          ).toISOString(),
          correlationId: record.correlationId || record.eventId,
          producer: record.producer || this.options.serviceName,
          payload: record.payload || {},
        };

        try {
          await this.options.publisher.publishEvent(envelope);
          await this.outboxModel.updateOne(
            { _id: record._id, status: 'pending' },
            {
              $set: {
                status: 'published',
                publishedAt: new Date(),
              },
            }
          );
          published += 1;
        } catch (err) {
          const nextAttempts = (record.attempts ?? 0) + 1;
          const terminal = nextAttempts >= maxAttempts;
          const errorMessage = err instanceof Error ? err.message : String(err);

          await this.outboxModel.updateOne(
            { _id: record._id },
            {
              $set: {
                attempts: nextAttempts,
                lastError: errorMessage.slice(0, 500),
                ...(terminal ? { status: 'failed' } : {}),
              },
            }
          );
          failed += 1;
        }
      }

      return { published, failed };
    } finally {
      this.inFlight = false;
    }
  }
}
