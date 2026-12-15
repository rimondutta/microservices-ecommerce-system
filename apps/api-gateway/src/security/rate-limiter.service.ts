import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import type { StructuredLogger } from '@toyhourse/logger';
import type { GatewayEnv } from '../config/gateway.env.js';
import type { GatewayRateLimitTier } from '../routing/route-resolver.js';

export const GATEWAY_ENV = 'GATEWAY_ENV';
export const GATEWAY_LOGGER = 'GATEWAY_LOGGER';

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  source: 'redis' | 'memory-fallback' | 'fail-open';
}

const TIER_LIMITS: Record<GatewayRateLimitTier, { limit: number; windowSeconds: number }> = {
  auth: { limit: 5, windowSeconds: 60 },
  order: { limit: 5, windowSeconds: 60 },
  ai: { limit: 20, windowSeconds: 60 },
  upload: { limit: 10, windowSeconds: 60 },
  global: { limit: 60, windowSeconds: 60 },
};

interface MemoryWindow {
  count: number;
  resetAtMs: number;
}

@Injectable()
export class RateLimiterService implements OnModuleDestroy {
  private redis: Redis | null = null;
  private readonly memoryBuckets = new Map<string, MemoryWindow>();
  private readonly maxMemoryBuckets = 5000;

  constructor(
    @Inject(GATEWAY_ENV) private readonly env: GatewayEnv,
    @Inject(GATEWAY_LOGGER) private readonly logger: StructuredLogger
  ) {
    if (this.env.REDIS_URL) {
      this.redis = new Redis(this.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 2000,
      });
      this.redis.on('error', (err) => {
        this.logger.warn('Redis rate-limiter connection error', { error: err.message });
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
      this.redis = null;
    }
  }

  async pingRedis(): Promise<{ up: boolean; latencyMs?: number; detail?: string }> {
    if (!this.redis) {
      return { up: false, detail: 'REDIS_URL not configured' };
    }
    const start = Date.now();
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      await this.redis.ping();
      return { up: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        up: false,
        detail: err instanceof Error ? err.message : 'Redis unreachable',
      };
    }
  }

  async check(ip: string, tier: GatewayRateLimitTier): Promise<RateLimitCheckResult> {
    const config = TIER_LIMITS[tier];
    const key = `gw:rl:${tier}:${ip}`;

    if (this.redis) {
      try {
        if (this.redis.status === 'wait') {
          await this.redis.connect();
        }
        const count = await this.redis.incr(key);
        if (count === 1) {
          await this.redis.expire(key, config.windowSeconds);
        }
        const ttl = await this.redis.ttl(key);
        const retryAfterSeconds = ttl > 0 ? ttl : config.windowSeconds;
        return {
          allowed: count <= config.limit,
          limit: config.limit,
          remaining: Math.max(0, config.limit - count),
          retryAfterSeconds,
          source: 'redis',
        };
      } catch (err) {
        this.logger.warn('Falling back from Redis rate limiter', {
          tier,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Security policy: high-risk tiers never fail open
    if (tier === 'auth' || tier === 'order' || tier === 'ai' || tier === 'upload') {
      return this.checkMemoryFallback(key, config.limit, config.windowSeconds);
    }

    return {
      allowed: true,
      limit: config.limit,
      remaining: config.limit,
      retryAfterSeconds: 0,
      source: 'fail-open',
    };
  }

  private checkMemoryFallback(
    key: string,
    limit: number,
    windowSeconds: number
  ): RateLimitCheckResult {
    const now = Date.now();
    if (this.memoryBuckets.size >= this.maxMemoryBuckets) {
      for (const [k, v] of this.memoryBuckets.entries()) {
        if (now > v.resetAtMs) this.memoryBuckets.delete(k);
      }
    }

    let bucket = this.memoryBuckets.get(key);
    if (!bucket || now > bucket.resetAtMs) {
      bucket = { count: 0, resetAtMs: now + windowSeconds * 1000 };
      this.memoryBuckets.set(key, bucket);
    }

    bucket.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAtMs - now) / 1000));
    return {
      allowed: bucket.count <= limit,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfterSeconds,
      source: 'memory-fallback',
    };
  }
}
