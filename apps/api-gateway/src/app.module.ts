import { Module } from '@nestjs/common';
import { createLogger } from '@toyhourse/logger';
import { ServiceMetricsRegistry, getCorrelationId } from '@toyhourse/observability';
import { loadGatewayEnv } from './config/gateway.env.js';
import { JwtVerifierService } from './auth/jwt-verifier.service.js';
import { HealthController } from './health/health.controller.js';
import { ProxyController } from './proxy/proxy.controller.js';
import { GATEWAY_METRICS, ProxyService } from './proxy/proxy.service.js';
import {
  GATEWAY_ENV,
  GATEWAY_LOGGER,
  RateLimiterService,
} from './security/rate-limiter.service.js';

@Module({
  controllers: [HealthController, ProxyController],
  providers: [
    {
      provide: GATEWAY_ENV,
      useFactory: () => loadGatewayEnv(),
    },
    {
      provide: GATEWAY_LOGGER,
      useFactory: (env: ReturnType<typeof loadGatewayEnv>) =>
        createLogger({
          service: env.SERVICE_NAME,
          minLevel: env.LOG_LEVEL,
          getCorrelationId,
        }),
      inject: [GATEWAY_ENV],
    },
    {
      provide: GATEWAY_METRICS,
      useFactory: (env: ReturnType<typeof loadGatewayEnv>) =>
        new ServiceMetricsRegistry(env.SERVICE_NAME),
      inject: [GATEWAY_ENV],
    },
    RateLimiterService,
    JwtVerifierService,
    ProxyService,
  ],
})
export class AppModule {}
