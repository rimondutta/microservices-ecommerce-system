import { Inject, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Connection } from 'mongoose';
import { DomainEventType } from '@toyhourse/contracts';
import { createLogger } from '@toyhourse/logger';
import { QUEUE_NAMES, ServiceMessagingWorker } from '@toyhourse/messaging';
import { ServiceMetricsRegistry, getCorrelationId } from '@toyhourse/observability';
import {
  AdminRoleGuard,
  CorrelationMetricsInterceptor,
  InternalGatewayGuard,
  SERVICE_AUTH_CONFIG,
  SERVICE_METRICS_TOKEN,
  createServiceMongoConnection,
} from '@toyhourse/service-kit';
import { loadUserEnv, UserEnv } from './config/user.env.js';
import { UserController } from './users/user.controller.js';
import {
  USER_ENV,
  USER_LOGGER,
  USER_MONGO_CONN,
  UserService,
} from './users/user.service.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, UserController],
  providers: [
    {
      provide: USER_ENV,
      useFactory: () => loadUserEnv(),
    },
    {
      provide: USER_LOGGER,
      useFactory: (env: UserEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [USER_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: UserEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [USER_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: UserEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [USER_ENV],
    },
    {
      provide: USER_MONGO_CONN,
      useFactory: async (
        env: UserEnv,
        logger: ReturnType<typeof createLogger>
      ) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [USER_ENV, USER_LOGGER],
    },
    InternalGatewayGuard,
    AdminRoleGuard,
    UserService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: UserEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>,
        userService: UserService
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
          subscriptions: [
            {
              queue: QUEUE_NAMES.USER_ORDER_EVENTS,
              consumerGroup: 'user-service-stats',
              handler: async (envelope) => {
                if (envelope.eventType === DomainEventType.ORDER_CREATED) {
                  await userService.projectOrderStatsFromEvent({
                    userId:
                      typeof envelope.payload.userId === 'string'
                        ? envelope.payload.userId
                        : undefined,
                    totalAmount:
                      typeof envelope.payload.totalAmount === 'number'
                        ? envelope.payload.totalAmount
                        : 0,
                    occurredAt: envelope.occurredAt,
                  });
                }
              },
            },
          ],
        }),
      inject: [USER_ENV, USER_MONGO_CONN, USER_LOGGER, UserService],
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorrelationMetricsInterceptor,
    },
  ],
})
export class AppModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(USER_MONGO_CONN) private readonly mongoConn: Connection,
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
