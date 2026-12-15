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
import { loadAuthEnv, AuthEnv } from './config/auth.env.js';
import {
  AUTH_ENV,
  AUTH_LOGGER,
  AUTH_MONGO_CONN,
  AuthService,
} from './auth/auth.service.js';
import { AuthController } from './auth/auth.controller.js';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController, AuthController],
  providers: [
    {
      provide: AUTH_ENV,
      useFactory: () => loadAuthEnv(),
    },
    {
      provide: AUTH_LOGGER,
      useFactory: (env: AuthEnv) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [AUTH_ENV],
    },
    {
      provide: SERVICE_METRICS_TOKEN,
      useFactory: (env: AuthEnv) => new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [AUTH_ENV],
    },
    {
      provide: SERVICE_AUTH_CONFIG,
      useFactory: (env: AuthEnv) => ({
        internalServiceSecret: env.INTERNAL_SERVICE_SECRET,
        requireGatewaySignature: env.REQUIRE_GATEWAY_SIGNATURE,
      }),
      inject: [AUTH_ENV],
    },
    {
      provide: AUTH_MONGO_CONN,
      useFactory: async (env: AuthEnv, logger: ReturnType<typeof createLogger>) =>
        createServiceMongoConnection({
          uri: env.MONGODB_URI,
          maxPoolSize: env.MONGO_MAX_POOL_SIZE,
          isProduction: env.NODE_ENV === 'production',
          logger,
          serviceName: env.SERVICE_NAME,
        }),
      inject: [AUTH_ENV, AUTH_LOGGER],
    },
    InternalGatewayGuard,
    AdminRoleGuard,
    AuthService,
    {
      provide: ServiceMessagingWorker,
      useFactory: (
        env: AuthEnv,
        mongoConn: Connection,
        logger: ReturnType<typeof createLogger>
      ) =>
        new ServiceMessagingWorker({
          rabbitUrl: env.RABBITMQ_URL,
          serviceName: env.SERVICE_NAME,
          mongoConn,
          logger,
        }),
      inject: [AUTH_ENV, AUTH_MONGO_CONN, AUTH_LOGGER],
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorrelationMetricsInterceptor,
    },
  ],
})
export class AppModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(AUTH_MONGO_CONN) private readonly mongoConn: Connection,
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
