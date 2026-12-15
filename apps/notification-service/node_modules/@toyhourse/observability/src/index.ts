import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';

export const TRACEPARENT_HEADER = 'traceparent';

export interface RequestTraceContext {
  correlationId: string;
  traceparent?: string;
  traceId?: string;
  spanId?: string;
  userId?: string;
}

const TRACEPARENT_REGEX = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i;

export function parseOrCreateTraceparent(incoming?: string): {
  traceparent: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
} {
  const newSpanId = randomBytes(8).toString('hex');
  const match = incoming ? TRACEPARENT_REGEX.exec(incoming.trim()) : null;
  const traceId = match?.[1]?.toLowerCase() ?? randomBytes(16).toString('hex');
  const parentSpanId = match?.[2]?.toLowerCase();
  return {
    traceparent: `00-${traceId}-${newSpanId}-01`,
    traceId,
    spanId: newSpanId,
    parentSpanId,
  };
}

export function normalizeRouteForMetrics(rawUrl?: string): string {
  const pathOnly = (rawUrl || '/').split('?')[0] || '/';
  return pathOnly
    .replace(/\/[0-9a-fA-F]{24}(?=\/|$)/g, '/:id')
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:uuid')
    .replace(/\/\d+(?=\/|$)/g, '/:num');
}

const traceStorage = new AsyncLocalStorage<RequestTraceContext>();

export function generateCorrelationId(): string {
  return randomUUID();
}

export function runWithTraceContext<T>(
  ctx: RequestTraceContext,
  fn: () => T
): T {
  return traceStorage.run(ctx, fn);
}

export function getTraceContext(): RequestTraceContext | undefined {
  return traceStorage.getStore();
}

export function getCorrelationId(): string | undefined {
  return traceStorage.getStore()?.correlationId;
}

export interface DependencyHealth {
  status: 'up' | 'down' | 'degraded';
  latencyMs?: number;
  detail?: string;
}

export interface ServiceHealthPayload {
  status: 'ok' | 'degraded' | 'error';
  service: string;
  version: string;
  uptimeSeconds: number;
  timestamp: string;
  dependencies: Record<string, DependencyHealth>;
}

export function buildHealthPayload(
  service: string,
  dependencies: Record<string, DependencyHealth>,
  version = '0.1.0'
): ServiceHealthPayload {
  const deps = Object.values(dependencies);
  const hasDown = deps.some((d) => d.status === 'down');
  const hasDegraded = deps.some((d) => d.status === 'degraded');

  return {
    status: hasDown ? 'error' : hasDegraded ? 'degraded' : 'ok',
    service,
    version,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    dependencies,
  };
}

/**
 * Lightweight Prometheus / OpenMetrics text exporter for Node.js services.
 * Avoids heavy per-pod overhead and integrates cleanly with Prometheus scrape targets.
 */
export class ServiceMetricsRegistry {
  private readonly counters = new Map<string, number>();
  private readonly durations = new Map<string, { count: number; sumSeconds: number }>();

  constructor(private readonly serviceName: string) {}

  incCounter(name: string, labels: Record<string, string | number> = {}, delta = 1): void {
    const key = this.formatKey(name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + delta);
  }

  observeDuration(
    name: string,
    durationMs: number,
    labels: Record<string, string | number> = {}
  ): void {
    const key = this.formatKey(name, labels);
    const current = this.durations.get(key) ?? { count: 0, sumSeconds: 0 };
    current.count += 1;
    current.sumSeconds += Math.max(0, durationMs) / 1000;
    this.durations.set(key, current);
  }

  private formatKey(name: string, labels: Record<string, string | number>): string {
    const merged = { service: this.serviceName, ...labels };
    const entries = Object.entries(merged)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}="${String(v).replace(/"/g, '\\"')}"`);
    return `${name}{${entries.join(',')}}`;
  }

  toPrometheusText(): string {
    const lines: string[] = [];
    for (const [metricKey, val] of this.counters.entries()) {
      lines.push(`${metricKey} ${val}`);
    }
    for (const [metricKey, stats] of this.durations.entries()) {
      const idx = metricKey.indexOf('{');
      const base = metricKey.slice(0, idx);
      const labelPart = metricKey.slice(idx);
      lines.push(`${base}_count${labelPart} ${stats.count}`);
      lines.push(`${base}_sum${labelPart} ${stats.sumSeconds.toFixed(6)}`);
    }
    lines.push(`process_uptime_seconds{service="${this.serviceName}"} ${process.uptime().toFixed(2)}`);
    const mem = process.memoryUsage();
    lines.push(`nodejs_heap_used_bytes{service="${this.serviceName}"} ${mem.heapUsed}`);
    lines.push(`process_resident_memory_bytes{service="${this.serviceName}"} ${mem.rss}`);
    return `${lines.join('\n')}\n`;
  }
}
