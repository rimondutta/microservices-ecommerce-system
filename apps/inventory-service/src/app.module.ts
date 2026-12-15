import { Inject, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Connection } from 'mongoose';
import { DomainEventType, type ProductSyncPayload } from '@toyhourse/contracts';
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
import { InventoryEnv, loadInventoryEnv } from './config/inventory.env.js';
import {
  INVENTORY_ENV,
  INVENTORY_LOGGER,
  INVENTORY_MONGO_CONN,
  InventoryService,
} from './inventory/inventory.service.js';
import { InventoryController } from './inventory/inventory.controller.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, InventoryController],
  providers: [
    {
      provide: INVENTORY_ENV,
      useFactory: () => loadInventoryEnv(),
    },
    {
      provide: INVENTORY_LOGGER,
      useFactory: (env: InventoryEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [INVENTORY_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: InventoryEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [INVENTORY_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: InventoryEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [INVENTORY_ENV],
    },
    {
      provide: INVENTORY_MONGO_CONN,
      useFactory: async (
        env: InventoryEnv,
        logger: ReturnType<typeof createLogger>
      ) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [INVENTORY_ENV, INVENTORY_LOGGER],
    },
    InternalGatewayGuard,
    AdminRoleGuard,
    InventoryService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: InventoryEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>,
        inventoryService: InventoryService
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
          subscriptions: [
            {
              queue: QUEUE_NAMES.INVENTORY_ORDER_EVENTS,
              consumerGroup: 'inventory-service',
              handler: async (envelope) => {
                if (
                  envelope.eventType === DomainEventType.PRODUCT_CREATED ||
                  envelope.eventType === DomainEventType.PRODUCT_UPDATED
                ) {
                  await inventoryService.syncFromCatalog(
                    envelope.payload as unknown as ProductSyncPayload
                  );
                } else if (
                  envelope.eventType === DomainEventType.ORDER_CANCELLED ||
                  envelope.eventType === DomainEventType.PAYMENT_FAILED
                ) {
                  const orderId =
                    typeof envelope.payload.orderId === 'string'
                      ? envelope.payload.orderId
                      : '';
                  const reason =
                    typeof envelope.payload.reason === 'string'
                      ? envelope.payload.reason
                      : envelope.eventType.toLowerCase();
                  if (orderId) {
                    await inventoryService.releaseReservation(orderId, reason);
                  }
                }
              },
            },
          ],
          jobs: [
            {
              name: 'sweep-expired-stock-reservations',
              intervalMs: 60_000,
              run: async () => {
                await inventoryService.sweepExpiredReservations();
              },
            },
          ],
        }),
      inject: [
        INVENTORY_ENV,
        INVENTORY_MONGO_CONN,
        INVENTORY_LOGGER,
        InventoryService,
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
    @Inject(INVENTORY_MONGO_CONN) private readonly mongoConn: Connection,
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
