import { Inject, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Connection } from 'mongoose';
import { createLogger } from '@toyhourse/logger';
import { QUEUE_NAMES, ServiceMessagingWorker } from '@toyhourse/messaging';
import { ServiceMetricsRegistry, getCorrelationId } from '@toyhourse/observability';
import {
  CorrelationMetricsInterceptor,
  InternalGatewayGuard,
  SERVICE_AUTH_CONFIG,
  SERVICE_METRICS_TOKEN,
  createServiceMongoConnection,
} from '@toyhourse/service-kit';
import {
  loadNotificationEnv,
  NotificationEnv,
} from './config/notification.env.js';
import { ExternalNotificationDispatcher } from './notifications/notification.dispatcher.js';
import { NotificationController } from './notifications/notification.controller.js';
import {
  NOTIFICATION_DISPATCHER,
  NOTIFICATION_ENV,
  NOTIFICATION_LOGGER,
  NOTIFICATION_MONGO_CONN,
  NotificationService,
} from './notifications/notification.service.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, NotificationController],
  providers: [
    {
      provide: NOTIFICATION_ENV,
      useFactory: () => loadNotificationEnv(),
    },
    {
      provide: NOTIFICATION_LOGGER,
      useFactory: (env: NotificationEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [NOTIFICATION_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: NotificationEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [NOTIFICATION_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: NotificationEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [NOTIFICATION_ENV],
    },
    {
      provide: NOTIFICATION_MONGO_CONN,
      useFactory: async (
        env: NotificationEnv,
        logger: ReturnType<typeof createLogger>
      ) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [NOTIFICATION_ENV, NOTIFICATION_LOGGER],
    },
    {
      provide: NOTIFICATION_DISPATCHER,
      useFactory: (
        env: NotificationEnv,
        logger: ReturnType<typeof createLogger>
      ) => new ExternalNotificationDispatcher(env, logger),
      inject: [NOTIFICATION_ENV, NOTIFICATION_LOGGER],
    },
    InternalGatewayGuard,
    NotificationService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: NotificationEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>,
        notificationService: NotificationService
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
          subscriptions: [
            {
              queue: QUEUE_NAMES.NOTIFICATION_EVENTS,
              consumerGroup: 'notification-service',
              handler: async (envelope) => {
                await notificationService.handleDomainEvent(envelope);
              },
            },
          ],
        }),
      inject: [
        NOTIFICATION_ENV,
        NOTIFICATION_MONGO_CONN,
        NOTIFICATION_LOGGER,
        NotificationService,
      ],
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorrelationMetricsInterceptor,
    },
  ],
})
export class AppModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(NOTIFICATION_MONGO_CONN) private readonly mongoConn: Connection,
    private readonly messaging: ServiceMessagingWorker
  ) {}

  async onModuleInit(): Promise<void> {
    await this.messaging.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.messaging.stop();
    await this.mongoConn.close().catch(() => {});
  }
}
