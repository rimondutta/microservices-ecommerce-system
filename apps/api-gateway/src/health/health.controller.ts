import { Controller, Get, Header, Inject } from '@nestjs/common';
import type {
  ServiceHealthPayload,
  ServiceMetricsRegistry,
} from '@toyhourse/observability';
import { buildHealthPayload } from '@toyhourse/observability';
import { GATEWAY_METRICS } from '../proxy/proxy.service.js';
import { RateLimiterService } from '../security/rate-limiter.service.js';

@Controller()
export class HealthController {
  constructor(
    private readonly rateLimiter: RateLimiterService,
    @Inject(GATEWAY_METRICS) private readonly metrics: ServiceMetricsRegistry
  ) {}

  @Get('health')
  async health(): Promise<ServiceHealthPayload> {
    const redisCheck = await this.rateLimiter.pingRedis();
    return buildHealthPayload('api-gateway', {
      redis: redisCheck.up
        ? { status: 'up', latencyMs: redisCheck.latencyMs }
        : { status: 'degraded', detail: redisCheck.detail },
    });
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  metricsText(): string {
    return this.metrics.toPrometheusText();
  }
}
