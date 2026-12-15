import type { Connection } from 'mongoose';
import type { StructuredLogger } from '@toyhourse/logger';
import { OutboxRelayWorker } from './outbox.relay.js';
import {
  type ConsumerSubscriptionOptions,
  RabbitMqBroker,
} from './rabbitmq.client.js';

export interface BackgroundJobSpec {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
}

export class ServiceMessagingWorker {
  readonly broker: RabbitMqBroker;
  readonly relay: OutboxRelayWorker;
  private readonly jobTimers: NodeJS.Timeout[] = [];
  private readonly subscriptions: ConsumerSubscriptionOptions[];
  private readonly jobs: BackgroundJobSpec[];
  private readonly logger: StructuredLogger;

  constructor(options: {
    rabbitUrl?: string;
    serviceName: string;
    mongoConn: Connection;
    logger: StructuredLogger;
    subscriptions?: Omit<ConsumerSubscriptionOptions, 'mongoConn'>[];
    jobs?: BackgroundJobSpec[];
    pollIntervalMs?: number;
  }) {
    this.logger = options.logger;
    this.broker = new RabbitMqBroker({
      url: options.rabbitUrl,
      serviceName: options.serviceName,
      logger: options.logger,
    });
    this.relay = new OutboxRelayWorker({
      mongoConn: options.mongoConn,
      publisher: this.broker,
      logger: options.logger,
      serviceName: options.serviceName,
      pollIntervalMs: options.pollIntervalMs ?? 1500,
      enabled: this.broker.isConfigured(),
    });
    this.subscriptions = (options.subscriptions ?? []).map((sub) => ({
      ...sub,
      mongoConn: options.mongoConn,
    }));
    this.jobs = options.jobs ?? [];
  }

  async start(): Promise<void> {
    for (const job of this.jobs) {
      const timer = setInterval(() => {
        job.run().catch((err) => {
          this.logger.warn(`Background job "${job.name}" failed`, {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }, job.intervalMs);
      timer.unref?.();
      this.jobTimers.push(timer);
    }

    if (!this.broker.isConfigured()) {
      return;
    }

    for (const sub of this.subscriptions) {
      await this.broker.subscribe(sub);
    }

    this.relay.start();
  }

  async stop(): Promise<void> {
    for (const timer of this.jobTimers) {
      clearInterval(timer);
    }
    this.jobTimers.length = 0;
    await this.relay.stop();
    await this.broker.close();
  }
}
