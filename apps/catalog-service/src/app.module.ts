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
import { CatalogEnv, loadCatalogEnv } from './config/catalog.env.js';
import {
  CATALOG_ENV,
  CATALOG_LOGGER,
  CATALOG_MONGO_CONN,
  CatalogCacheService,
} from './cache/catalog-cache.service.js';
import { CatalogService } from './catalog/catalog.service.js';
import { CatalogController } from './catalog/catalog.controller.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, CatalogController],
  providers: [
    {
      provide: CATALOG_ENV,
      useFactory: () => loadCatalogEnv(),
    },
    {
      provide: CATALOG_LOGGER,
      useFactory: (env: CatalogEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [CATALOG_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: CatalogEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [CATALOG_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: CatalogEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [CATALOG_ENV],
    },
    {
      provide: CATALOG_MONGO_CONN,
      useFactory: async (
        env: CatalogEnv,
        logger: ReturnType<typeof createLogger>
      ) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [CATALOG_ENV, CATALOG_LOGGER],
    },
    CatalogCacheService,
    InternalGatewayGuard,
    AdminRoleGuard,
    CatalogService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: CatalogEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>,
        catalogService: CatalogService
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
          subscriptions: [
            {
              queue: QUEUE_NAMES.CATALOG_STOCK_EVENTS,
              consumerGroup: 'catalog-service',
              handler: async (envelope) => {
                if (
                  envelope.eventType !== DomainEventType.STOCK_RESERVED &&
                  envelope.eventType !== DomainEventType.STOCK_RELEASED
                ) {
                  return;
                }
                const items = Array.isArray(envelope.payload.items)
                  ? (envelope.payload.items as Array<{
                      productId?: string;
                      variantId?: string;
                      availableQty?: number;
                    }>)
                  : [];
                for (const item of items) {
                  if (item.productId && typeof item.availableQty === 'number') {
                    await catalogService.updateStockProjection({
                      productId: item.productId,
                      variantId: item.variantId,
                      availableQty: item.availableQty,
                    });
                  }
                }
              },
            },
          ],
        }),
      inject: [CATALOG_ENV, CATALOG_MONGO_CONN, CATALOG_LOGGER, CatalogService],
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorrelationMetricsInterceptor,
    },
  ],
})
export class AppModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(CATALOG_MONGO_CONN) private readonly mongoConn: Connection,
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
