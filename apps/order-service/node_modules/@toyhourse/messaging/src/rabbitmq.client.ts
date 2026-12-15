import amqp from 'amqplib';
import type { ChannelModel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import type { Connection, Model } from 'mongoose';
import {
  ECOMMERCE_EVENTS_EXCHANGE,
  RoutingKeyMap,
  type DomainEventEnvelope,
  type DomainEventName,
} from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { runWithTraceContext } from '@toyhourse/observability';
import {
  getProcessedEventModel,
  isEventAlreadyProcessed,
  markEventProcessed,
  type ProcessedEventDoc,
} from './processed-event.schema.js';
import {
  assertEcommerceTopology,
  computeRetryDelayMs,
  getRetryDelayQueueName,
} from './topology.js';

export interface EventPublisher {
  publishEvent<TPayload = unknown>(
    envelope: DomainEventEnvelope<TPayload>
  ): Promise<void>;
}

export type DomainEventHandler = (
  envelope: DomainEventEnvelope<Record<string, unknown>>
) => Promise<void>;

export interface ConsumerSubscriptionOptions {
  queue: string;
  consumerGroup: string;
  handler: DomainEventHandler;
  mongoConn?: Connection;
  prefetch?: number;
  maxRetries?: number;
}

export interface DispatchChannelAdapter {
  ack(message: ConsumeMessage): void;
  nack(message: ConsumeMessage, allUpTo: boolean, requeue: boolean): void;
  sendToQueue(
    queue: string,
    content: Buffer,
    options?: Record<string, unknown>
  ): boolean;
}

/**
 * Pure message dispatch helper supporting manual acks, MongoDB idempotency,
 * TTL-backoff retry routing, and terminal DLQ dead-lettering.
 */
export async function dispatchConsumerMessage(params: {
  channel: DispatchChannelAdapter;
  msg: ConsumeMessage;
  queue: string;
  consumerGroup: string;
  handler: DomainEventHandler;
  processedModel?: Model<ProcessedEventDoc>;
  logger: StructuredLogger;
  maxRetries: number;
}): Promise<'acked' | 'duplicate' | 'retried' | 'dlq'> {
  let envelope: DomainEventEnvelope<Record<string, unknown>>;
  try {
    envelope = JSON.parse(
      params.msg.content.toString('utf8')
    ) as DomainEventEnvelope<Record<string, unknown>>;
    if (!envelope?.eventId || !envelope?.eventType) {
      throw new Error('Malformed domain event envelope');
    }
  } catch (err) {
    params.logger.error('Dead-lettering unparseable RabbitMQ message', err, {
      queue: params.queue,
    });
    params.channel.nack(params.msg, false, false);
    return 'dlq';
  }

  const correlationId = envelope.correlationId || envelope.eventId;
  const headers = params.msg.properties.headers || {};
  const retryCount = Number(headers['x-retry-count'] ?? 0) || 0;

  return runWithTraceContext({ correlationId }, async () => {
    if (params.processedModel) {
      const alreadyDone = await isEventAlreadyProcessed(
        params.processedModel,
        envelope.eventId,
        params.consumerGroup
      );
      if (alreadyDone) {
        params.channel.ack(params.msg);
        return 'duplicate';
      }
    }

    try {
      await params.handler(envelope);
      if (params.processedModel) {
        await markEventProcessed(params.processedModel, {
          eventId: envelope.eventId,
          consumerGroup: params.consumerGroup,
          eventType: envelope.eventType,
        });
      }
      params.channel.ack(params.msg);
      return 'acked';
    } catch (err) {
      const nextAttempt = retryCount + 1;
      if (nextAttempt <= params.maxRetries) {
        const delayMs = computeRetryDelayMs(retryCount);
        const retryQueue = getRetryDelayQueueName(params.queue, delayMs);
        params.logger.warn('Retrying failed RabbitMQ message via delay queue', {
          queue: params.queue,
          retryQueue,
          attempt: nextAttempt,
          eventId: envelope.eventId,
          eventType: envelope.eventType,
          error: err instanceof Error ? err.message : String(err),
        });
        params.channel.sendToQueue(retryQueue, params.msg.content, {
          persistent: true,
          deliveryMode: 2,
          contentType: 'application/json',
          messageId: envelope.eventId,
          correlationId,
          headers: {
            ...headers,
            'x-retry-count': nextAttempt,
          },
        });
        params.channel.ack(params.msg);
        return 'retried';
      }

      params.logger.error(
        'Max retries exceeded; dead-lettering message to DLQ',
        err,
        {
          queue: params.queue,
          eventId: envelope.eventId,
          eventType: envelope.eventType,
          attempts: retryCount,
        }
      );
      params.channel.nack(params.msg, false, false);
      return 'dlq';
    }
  });
}

export class RabbitMqBroker implements EventPublisher {
  private connection: ChannelModel | null = null;
  private confirmChannel: ConfirmChannel | null = null;
  private connectingPromise: Promise<ConfirmChannel> | null = null;
  private readonly subscriptions: ConsumerSubscriptionOptions[] = [];
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly options: {
      url?: string;
      serviceName: string;
      logger: StructuredLogger;
      defaultPrefetch?: number;
    }
  ) {}

  isConfigured(): boolean {
    return Boolean(this.options.url && this.options.url.trim().length > 0);
  }

  isConnected(): boolean {
    return Boolean(this.connection && this.confirmChannel);
  }

  async connect(): Promise<void> {
    if (!this.isConfigured() || this.closed) return;
    await this.ensureChannel();
  }

  private async ensureChannel(): Promise<ConfirmChannel> {
    if (this.confirmChannel) return this.confirmChannel;
    if (this.connectingPromise) return this.connectingPromise;

    this.connectingPromise = (async () => {
      const url = this.options.url!;
      const conn = await amqp.connect(url, { heartbeat: 60 });
      conn.on('error', (err: unknown) => {
        this.options.logger.warn('RabbitMQ connection error', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      conn.on('close', () => {
        this.connection = null;
        this.confirmChannel = null;
        if (!this.closed) {
          this.scheduleReconnect();
        }
      });

      const ch = await conn.createConfirmChannel();
      await assertEcommerceTopology(ch);

      this.connection = conn;
      this.confirmChannel = ch;
      this.options.logger.info('Connected to RabbitMQ broker with ConfirmChannel');

      for (const sub of this.subscriptions) {
        await this.attachConsumer(sub);
      }

      return ch;
    })();

    try {
      return await this.connectingPromise;
    } finally {
      this.connectingPromise = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.closed) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) {
        this.ensureChannel().catch((err) => {
          this.options.logger.warn('RabbitMQ reconnect attempt failed', {
            error: err instanceof Error ? err.message : String(err),
          });
          this.scheduleReconnect();
        });
      }
    }, 3000);
    this.reconnectTimer.unref?.();
  }

  async publishEvent<TPayload = unknown>(
    envelope: DomainEventEnvelope<TPayload>
  ): Promise<void> {
    if (!this.isConfigured()) {
      throw new Error('RABBITMQ_URL not configured');
    }
    const ch = await this.ensureChannel();
    const routingKey =
      RoutingKeyMap[envelope.eventType as DomainEventName] ??
      envelope.eventType.toLowerCase().replace(/_/g, '.');
    const body = Buffer.from(JSON.stringify(envelope), 'utf8');

    const ok = ch.publish(ECOMMERCE_EVENTS_EXCHANGE, routingKey, body, {
      persistent: true,
      deliveryMode: 2,
      contentType: 'application/json',
      messageId: envelope.eventId,
      correlationId: envelope.correlationId,
      timestamp: Date.now(),
      headers: {
        'x-event-type': envelope.eventType,
        'x-event-version': envelope.version,
        'x-retry-count': 0,
      },
    });
    if (!ok) {
      await new Promise<void>((resolve) => ch.once('drain', resolve));
    }
    await ch.waitForConfirms();
  }

  async subscribe(sub: ConsumerSubscriptionOptions): Promise<void> {
    this.subscriptions.push(sub);
    if (!this.isConfigured()) return;
    try {
      await this.ensureChannel();
    } catch (err) {
      this.options.logger.warn('Initial RabbitMQ subscribe failed; will retry', {
        queue: sub.queue,
        error: err instanceof Error ? err.message : String(err),
      });
      this.scheduleReconnect();
    }
  }

  private async attachConsumer(sub: ConsumerSubscriptionOptions): Promise<void> {
    if (!this.connection) return;
    const ch = await this.connection.createChannel();
    await ch.prefetch(sub.prefetch ?? this.options.defaultPrefetch ?? 10);
    const processedModel = sub.mongoConn
      ? getProcessedEventModel(sub.mongoConn)
      : undefined;

    await ch.consume(
      sub.queue,
      async (msg) => {
        if (!msg) return;
        await dispatchConsumerMessage({
          channel: ch,
          msg,
          queue: sub.queue,
          consumerGroup: sub.consumerGroup,
          handler: sub.handler,
          processedModel,
          logger: this.options.logger,
          maxRetries: sub.maxRetries ?? 3,
        });
      },
      { noAck: false }
    );

    this.options.logger.info('RabbitMQ consumer listening', {
      queue: sub.queue,
      consumerGroup: sub.consumerGroup,
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.confirmChannel) {
      await this.confirmChannel.close().catch(() => {});
      this.confirmChannel = null;
    }
    if (this.connection) {
      await this.connection.close().catch(() => {});
      this.connection = null;
    }
  }
}
