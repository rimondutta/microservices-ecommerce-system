import { Inject, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Connection } from 'mongoose';
import { createLogger } from '@toyhourse/logger';
import { ServiceMessagingWorker } from '@toyhourse/messaging';
import { ServiceMetricsRegistry, getCorrelationId } from '@toyhourse/observability';
import {
  AdminRoleGuard,
  CorrelationMetricsInterceptor,
  InternalGatewayGuard,
  SERVICE_AUTH_CONFIG,
  SERVICE_METRICS_TOKEN,
  createServiceMongoConnection,
} from '@toyhourse/service-kit';
import { loadPromotionEnv, PromotionEnv } from './config/promotion.env.js';
import { PromotionController } from './promotions/promotion.controller.js';
import {
  PROMOTION_ENV,
  PROMOTION_LOGGER,
  PROMOTION_MONGO_CONN,
  PromotionService,
} from './promotions/promotion.service.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, PromotionController],
  providers: [
    {
      provide: PROMOTION_ENV,
      useFactory: () => loadPromotionEnv(),
    },
    {
      provide: PROMOTION_LOGGER,
      useFactory: (env: PromotionEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [PROMOTION_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: PromotionEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [PROMOTION_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: PromotionEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [PROMOTION_ENV],
    },
    {
      provide: PROMOTION_MONGO_CONN,
      useFactory: async (
        env: PromotionEnv,
        logger: ReturnType<typeof createLogger>
      ) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [PROMOTION_ENV, PROMOTION_LOGGER],
    },
    InternalGatewayGuard,
    AdminRoleGuard,
    PromotionService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: PromotionEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
        }),
      inject: [PROMOTION_ENV, PROMOTION_MONGO_CONN, PROMOTION_LOGGER],
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorrelationMetricsInterceptor,
    },
  ],
})
export class AppModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(PROMOTION_MONGO_CONN) private readonly mongoConn: Connection,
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
