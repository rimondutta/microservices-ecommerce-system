import { Controller, Get, Header, Inject } from '@nestjs/common';
import type { Connection } from 'mongoose';
import type {
  ServiceHealthPayload,
  ServiceMetricsRegistry,
} from '@toyhourse/observability';
import { buildHealthPayload } from '@toyhourse/observability';
import { pingMongoConnection, SERVICE_METRICS_TOKEN } from '@toyhourse/service-kit';
import { AUTH_MONGO_CONN } from '../auth/auth.service.js';

@Controller()
export class HealthController {
  constructor(
    @Inject(AUTH_MONGO_CONN) private readonly mongoConn: Connection,
    @Inject(SERVICE_METRICS_TOKEN) private readonly metrics: ServiceMetricsRegistry
  ) {}

  @Get('health')
  async health(): Promise<ServiceHealthPayload> {
    const mongoHealth = await pingMongoConnection(this.mongoConn);
    return buildHealthPayload('auth-service', { mongo: mongoHealth });
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  metricsText(): string {
    return this.metrics.toPrometheusText();
  }
}
