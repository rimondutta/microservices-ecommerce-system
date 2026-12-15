import { Controller, Get, Header, Inject } from '@nestjs/common';
import type { Connection } from 'mongoose';
import type {
  ServiceHealthPayload,
  ServiceMetricsRegistry,
} from '@toyhourse/observability';
import { buildHealthPayload } from '@toyhourse/observability';
import { pingMongoConnection, SERVICE_METRICS_TOKEN } from '@toyhourse/service-kit';
import { PROMOTION_MONGO_CONN } from '../promotions/promotion.service.js';

@Controller()
export class HealthController {
  constructor(
    @Inject(PROMOTION_MONGO_CONN) private readonly mongoConn: Connection,
    @Inject(SERVICE_METRICS_TOKEN) private readonly metrics: ServiceMetricsRegistry
  ) {}

  @Get('health')
  async health(): Promise<ServiceHealthPayload> {
    const mongo = await pingMongoConnection(this.mongoConn);
    return buildHealthPayload('promotion-service', { mongo });
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  metricsText(): string {
    return this.metrics.toPrometheusText();
  }
}
