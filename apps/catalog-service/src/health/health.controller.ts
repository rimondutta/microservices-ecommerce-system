import { Controller, Get, Header, Inject } from '@nestjs/common';
import type { Connection } from 'mongoose';
import type {
  ServiceHealthPayload,
  ServiceMetricsRegistry,
} from '@toyhourse/observability';
import { buildHealthPayload } from '@toyhourse/observability';
import { pingMongoConnection, SERVICE_METRICS_TOKEN } from '@toyhourse/service-kit';
import {
  CATALOG_MONGO_CONN,
  CatalogCacheService,
} from '../cache/catalog-cache.service.js';

@Controller()
export class HealthController {
  constructor(
    @Inject(CATALOG_MONGO_CONN) private readonly mongoConn: Connection,
    private readonly cache: CatalogCacheService,
    @Inject(SERVICE_METRICS_TOKEN) private readonly metrics: ServiceMetricsRegistry
  ) {}

  @Get('health')
  async health(): Promise<ServiceHealthPayload> {
    const [mongo, redis] = await Promise.all([
      pingMongoConnection(this.mongoConn),
      this.cache.ping(),
    ]);
    return buildHealthPayload('catalog-service', { mongo, redis });
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  metricsText(): string {
    return this.metrics.toPrometheusText();
  }
}
