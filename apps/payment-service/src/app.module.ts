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
import { loadPaymentEnv, PaymentEnv } from './config/payment.env.js';
import {
  HttpPaymentDownstreamClient,
  RealStripeClientAdapter,
} from './payments/payment.downstream.js';
import { PaymentController } from './payments/payment.controller.js';
import {
  PAYMENT_DOWNSTREAM_CLIENT,
  PAYMENT_ENV,
  PAYMENT_LOGGER,
  PAYMENT_MONGO_CONN,
  PaymentService,
  STRIPE_CLIENT_ADAPTER,
} from './payments/payment.service.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, PaymentController],
  providers: [
    {
      provide: PAYMENT_ENV,
      useFactory: () => loadPaymentEnv(),
    },
    {
      provide: PAYMENT_LOGGER,
      useFactory: (env: PaymentEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [PAYMENT_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: PaymentEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [PAYMENT_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: PaymentEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [PAYMENT_ENV],
    },
    {
      provide: PAYMENT_MONGO_CONN,
      useFactory: async (
        env: PaymentEnv,
        logger: ReturnType<typeof createLogger>
      ) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [PAYMENT_ENV, PAYMENT_LOGGER],
    },
    {
      provide: PAYMENT_DOWNSTREAM_CLIENT,
      useFactory: (env: PaymentEnv) => new HttpPaymentDownstreamClient(env),
      inject: [PAYMENT_ENV],
    },
    {
      provide: STRIPE_CLIENT_ADAPTER,
      useFactory: (env: PaymentEnv) => new RealStripeClientAdapter(env),
      inject: [PAYMENT_ENV],
    },
    InternalGatewayGuard,
    AdminRoleGuard,
    PaymentService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: PaymentEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
        }),
      inject: [PAYMENT_ENV, PAYMENT_MONGO_CONN, PAYMENT_LOGGER],
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorrelationMetricsInterceptor,
    },
  ],
})
export class AppModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(PAYMENT_MONGO_CONN) private readonly mongoConn: Connection,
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
