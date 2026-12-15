import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import type { StructuredLogger } from '@toyhourse/logger';
import type { DependencyHealth, ServiceMetricsRegistry } from '@toyhourse/observability';
import { SERVICE_METRICS_TOKEN } from '@toyhourse/service-kit';
import type { CatalogEnv } from '../config/catalog.env.js';

export const CATALOG_ENV = 'CATALOG_ENV';
export const CATALOG_LOGGER = 'CATALOG_LOGGER';
export const CATALOG_MONGO_CONN = 'CATALOG_MONGO_CONN';

export interface RedisCacheClientLike {
  status: string;
  connect(): Promise<unknown>;
  ping(): Promise<unknown>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  scan(
    cursor: string,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number
  ): Promise<[string, string[]]>;
  del(...keys: string[]): Promise<number>;
  quit(): Promise<unknown>;
}

const CIRCUIT_COOLDOWN_MS = 10_000;
const CACHE_KEY_VERSION = 'v1';

@Injectable()
export class CatalogCacheService implements OnModuleDestroy {
  private redis: RedisCacheClientLike | null = null;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private circuitOpenUntil = 0;

  constructor(
    @Inject(CATALOG_ENV) private readonly env: CatalogEnv,
    @Inject(CATALOG_LOGGER) private readonly logger: StructuredLogger,
    @Optional()
    @Inject(SERVICE_METRICS_TOKEN)
    private readonly metrics?: ServiceMetricsRegistry,
    @Optional() injectedRedis?: RedisCacheClientLike
  ) {
    if (injectedRedis) {
      this.redis = injectedRedis;
    } else if (this.env.REDIS_URL) {
      const client = new Redis(this.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 2000,
      });
      client.on('error', (err) => {
        this.tripCircuit(err);
      });
      this.redis = client as unknown as RedisCacheClientLike;
    }
  }

  private versionKey(rawKey: string): string {
    return `${CACHE_KEY_VERSION}:${rawKey}`;
  }

  private isCircuitClosed(): boolean {
    return Date.now() >= this.circuitOpenUntil;
  }

  private tripCircuit(err: unknown): void {
    const alreadyOpen = Date.now() < this.circuitOpenUntil;
    this.circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    this.metrics?.incCounter('cache_operations_total', { operation: 'fallback' });
    if (!alreadyOpen) {
      this.logger.warn('Catalog Redis degraded; circuit opened for 10s', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
      this.redis = null;
    }
  }

  async ping(): Promise<DependencyHealth> {
    if (!this.redis) {
      return { status: 'degraded', detail: 'REDIS_URL not configured' };
    }
    if (!this.isCircuitClosed()) {
      return { status: 'degraded', detail: 'Redis circuit breaker open' };
    }
    const start = Date.now();
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      await this.redis.ping();
      return { status: 'up', latencyMs: Date.now() - start };
    } catch (err) {
      this.tripCircuit(err);
      return {
        status: 'degraded',
        detail: err instanceof Error ? err.message : 'Redis unreachable',
      };
    }
  }

  /**
   * Cache-aside with single-flight stampede protection and fail-open circuit breaker.
   */
  async getOrSet<T>(
    key: string,
    ttlSeconds: number,
    fetcher: () => Promise<T>
  ): Promise<T> {
    const versionedKey = this.versionKey(key);

    if (this.redis && this.isCircuitClosed()) {
      try {
        if (this.redis.status === 'wait') {
          await this.redis.connect();
        }
        const raw = await this.redis.get(versionedKey);
        if (raw) {
          this.metrics?.incCounter('cache_operations_total', { operation: 'hit' });
          return JSON.parse(raw) as T;
        }
        this.metrics?.incCounter('cache_operations_total', { operation: 'miss' });
      } catch (err) {
        this.tripCircuit(err);
      }
    }

    const existingFlight = this.inFlight.get(versionedKey) as Promise<T> | undefined;
    if (existingFlight) {
      this.metrics?.incCounter('cache_operations_total', { operation: 'coalesced' });
      return existingFlight;
    }

    const promise = (async () => {
      try {
        const value = await fetcher();
        if (this.redis && this.isCircuitClosed()) {
          this.redis
            .set(versionedKey, JSON.stringify(value), 'EX', ttlSeconds)
            .catch((err) => this.tripCircuit(err));
        }
        return value;
      } finally {
        this.inFlight.delete(versionedKey);
      }
    })();

    this.inFlight.set(versionedKey, promise);
    return promise;
  }

  async invalidatePatterns(...patterns: string[]): Promise<void> {
    if (!this.redis || !this.isCircuitClosed() || patterns.length === 0) return;
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      for (const pattern of patterns) {
        const scopedPattern = pattern.startsWith(`${CACHE_KEY_VERSION}:`)
          ? pattern
          : `${CACHE_KEY_VERSION}:${pattern}`;
        let cursor = '0';
        do {
          const [nextCursor, keys] = await this.redis.scan(
            cursor,
            'MATCH',
            scopedPattern,
            'COUNT',
            100
          );
          cursor = nextCursor;
          if (keys.length > 0) {
            await this.redis.del(...keys);
          }
        } while (cursor !== '0');
      }
      this.metrics?.incCounter('cache_operations_total', { operation: 'invalidate' });
    } catch (err) {
      this.tripCircuit(err);
    }
  }
}
