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
import { OrderEnv, loadOrderEnv } from './config/order.env.js';
import { HttpOrderDownstreamGateway } from './orders/downstream.client.js';
import { OrderController } from './orders/order.controller.js';
import {
  ORDER_DOWNSTREAM_GATEWAY,
  ORDER_ENV,
  ORDER_LOGGER,
  ORDER_MONGO_CONN,
  OrderService,
} from './orders/order.service.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, OrderController],
  providers: [
    {
      provide: ORDER_ENV,
      useFactory: () => loadOrderEnv(),
    },
    {
      provide: ORDER_LOGGER,
      useFactory: (env: OrderEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [ORDER_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: OrderEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [ORDER_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: OrderEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [ORDER_ENV],
    },
    {
      provide: ORDER_MONGO_CONN,
      useFactory: async (env: OrderEnv, logger: ReturnType<typeof createLogger>) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [ORDER_ENV, ORDER_LOGGER],
    },
    {
      provide: ORDER_DOWNSTREAM_GATEWAY,
      useFactory: (env: OrderEnv) => new HttpOrderDownstreamGateway(env),
      inject: [ORDER_ENV],
    },
    InternalGatewayGuard,
    AdminRoleGuard,
    OrderService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: OrderEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>,
        orderService: OrderService
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
          subscriptions: [
            {
              queue: QUEUE_NAMES.ORDER_PAYMENT_EVENTS,
              consumerGroup: 'order-service',
              handler: async (envelope) => {
                const orderId =
                  typeof envelope.payload.orderId === 'string'
                    ? envelope.payload.orderId
                    : '';
                if (!orderId) return;

                const paymentIntentId =
                  typeof envelope.payload.providerIntentId === 'string'
                    ? envelope.payload.providerIntentId
                    : undefined;

                if (envelope.eventType === DomainEventType.PAYMENT_SUCCESS) {
                  await orderService.applyInternalPaymentStatus(orderId, {
                    paymentStatus: 'paid',
                    paymentIntentId,
                    reason: 'rabbitmq_payment_success',
                  });
                } else if (envelope.eventType === DomainEventType.PAYMENT_FAILED) {
                  await orderService.applyInternalPaymentStatus(orderId, {
                    paymentStatus: 'failed',
                    paymentIntentId,
                    reason:
                      typeof envelope.payload.reason === 'string'
                        ? envelope.payload.reason
                        : 'rabbitmq_payment_failed',
                  });
                }
              },
            },
          ],
        }),
      inject: [ORDER_ENV, ORDER_MONGO_CONN, ORDER_LOGGER, OrderService],
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorrelationMetricsInterceptor,
    },
  ],
})
export class AppModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(ORDER_MONGO_CONN) private readonly mongoConn: Connection,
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
