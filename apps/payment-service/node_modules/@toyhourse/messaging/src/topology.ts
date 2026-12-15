import {
  ECOMMERCE_DLX_EXCHANGE,
  ECOMMERCE_EVENTS_EXCHANGE,
  ECOMMERCE_RETRY_EXCHANGE,
  getDlqName,
} from '@toyhourse/contracts';

export const QUEUE_NAMES = {
  NOTIFICATION_EVENTS: 'notification.events',
  ORDER_PAYMENT_EVENTS: 'order.payment.events',
  INVENTORY_ORDER_EVENTS: 'inventory.order.events',
  CATALOG_STOCK_EVENTS: 'catalog.stock.events',
  USER_ORDER_EVENTS: 'user.order.events',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const RETRY_BACKOFF_MS = [1000, 5000, 15000] as const;

export function computeRetryDelayMs(attemptIndex: number): number {
  const clamped = Math.max(0, Math.min(attemptIndex, RETRY_BACKOFF_MS.length - 1));
  return RETRY_BACKOFF_MS[clamped] ?? 15000;
}

export function getRetryDelayQueueName(queueName: string, delayMs: number): string {
  return `${queueName}.retry.${delayMs}ms`;
}

export interface TopologyChannel {
  assertExchange(
    exchange: string,
    type: string,
    options?: Record<string, unknown>
  ): Promise<unknown>;
  assertQueue(queue: string, options?: Record<string, unknown>): Promise<unknown>;
  bindQueue(
    queue: string,
    source: string,
    pattern: string
  ): Promise<unknown>;
}

const QUEUE_BINDINGS: Record<QueueName, string[]> = {
  'notification.events': ['order.#', 'notification.*'],
  'order.payment.events': ['payment.*'],
  'inventory.order.events': ['product.*', 'order.cancelled', 'payment.*'],
  'catalog.stock.events': ['stock.*'],
  'user.order.events': ['order.created'],
};

/**
 * Ensures durable topic, retry, and DLX exchanges, plus target queues and DLQs exist.
 * Matches infrastructure/rabbitmq/definitions.json idempotently.
 */
export async function assertEcommerceTopology(
  channel: TopologyChannel
): Promise<void> {
  await channel.assertExchange(ECOMMERCE_EVENTS_EXCHANGE, 'topic', {
    durable: true,
  });
  await channel.assertExchange(ECOMMERCE_RETRY_EXCHANGE, 'direct', {
    durable: true,
  });
  await channel.assertExchange(ECOMMERCE_DLX_EXCHANGE, 'direct', {
    durable: true,
  });

  for (const [queue, routingKeys] of Object.entries(QUEUE_BINDINGS) as Array<
    [QueueName, string[]]
  >) {
    const dlq = getDlqName(queue);
    await channel.assertQueue(dlq, { durable: true });
    await channel.bindQueue(dlq, ECOMMERCE_DLX_EXCHANGE, dlq);

    await channel.assertQueue(queue, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': ECOMMERCE_DLX_EXCHANGE,
        'x-dead-letter-routing-key': dlq,
      },
    });

    for (const key of routingKeys) {
      await channel.bindQueue(queue, ECOMMERCE_EVENTS_EXCHANGE, key);
    }

    // Declare exponential backoff retry delay queues (route back into target queue on TTL expiry)
    for (const delayMs of RETRY_BACKOFF_MS) {
      const retryQueue = getRetryDelayQueueName(queue, delayMs);
      await channel.assertQueue(retryQueue, {
        durable: true,
        arguments: {
          'x-message-ttl': delayMs,
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': queue,
        },
      });
    }
  }
}
