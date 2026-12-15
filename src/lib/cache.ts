/**
 * Multi-tier Redis-backed cache layer with:
 *   - Bounded L1 in-memory cache
 *   - SHA-256 key normalization/length guards
 *   - Single-flight promise coalescing against stampedes
 *   - Non-blocking L2 Redis writes & fail-open circuit breaker
 */
import crypto from 'node:crypto';
import { redis, hasRedis } from '@/lib/redis';

const PREFIX = 'cache:';
const MAX_KEY_LENGTH = 160;
const MAX_MEMORY_ENTRIES = 500;
const CIRCUIT_COOLDOWN_MS = 10_000;

interface MemoryEntry {
  value: unknown;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryEntry>();
const inFlight = new Map<string, Promise<unknown>>();
let circuitOpenUntil = 0;

function prefixed(key: string): string {
  const normalized = key.replace(/[\r\n\s]+/g, '_');
  const full = normalized.startsWith(PREFIX) ? normalized : `${PREFIX}${normalized}`;
  if (full.length <= MAX_KEY_LENGTH) {
    return full;
  }
  const hash = crypto.createHash('sha256').update(full).digest('hex').slice(0, 24);
  return `${PREFIX}h:${hash}`;
}

export function hashCacheKeyPart(value: string): string {
  const clean = value.trim().toLowerCase();
  if (!clean) return 'none';
  return crypto.createHash('sha256').update(clean).digest('hex').slice(0, 16);
}

function getFromMemory<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value as T;
}

function setToMemory(key: string, value: unknown, ttlSeconds: number) {
  if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  // Small TTL jitter (+/-10%) avoids synchronized mass expiration
  const jitter = 0.9 + Math.random() * 0.2;
  const ttlMs = Math.max(1000, Math.round(ttlSeconds * 1000 * jitter));
  memoryCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

function invalidateMemory(pattern: string) {
  if (!pattern.includes('*')) {
    memoryCache.delete(pattern);
    return;
  }
  const prefix = pattern.replace(/\*.*$/, '');
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
}

function isRedisCircuitClosed(): boolean {
  return Date.now() >= circuitOpenUntil;
}

function tripRedisCircuit(context: string, err: unknown): void {
  const alreadyOpen = Date.now() < circuitOpenUntil;
  circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
  if (!alreadyOpen) {
    console.warn(
      `[cache] Redis degraded (${context}); circuit opened for 10s:`,
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function withCache<T>(
  key: string,
  ttl: number,
  fn: () => Promise<T>
): Promise<T> {
  const cacheKey = prefixed(key);

  // 1. Check L1 In-Memory Cache
  const memoryHit = getFromMemory<T>(cacheKey);
  if (memoryHit !== null && memoryHit !== undefined) {
    return memoryHit;
  }

  // 2. Single-flight coalescing per process prevents concurrent DB stampedes
  const existingFlight = inFlight.get(cacheKey) as Promise<T> | undefined;
  if (existingFlight) {
    return existingFlight;
  }

  const execution = (async (): Promise<T> => {
    const isBuildTime = process.env.NEXT_PHASE === 'phase-production-build';
    const canUseRedis = Boolean(hasRedis && redis && !isBuildTime && isRedisCircuitClosed());

    if (canUseRedis && redis) {
      try {
        const cached = await redis.get<T>(cacheKey);
        if (cached !== null && cached !== undefined) {
          setToMemory(cacheKey, cached, ttl);
          return cached;
        }
      } catch (err: unknown) {
        tripRedisCircuit(`GET ${cacheKey}`, err);
      }
    }

    const value = await fn();
    setToMemory(cacheKey, value, canUseRedis ? ttl : Math.min(ttl, 120));

    if (canUseRedis && redis && isRedisCircuitClosed()) {
      // Non-blocking background write to Redis so client responses stay fast
      redis.setex(cacheKey, ttl, JSON.stringify(value)).catch((err: unknown) => {
        tripRedisCircuit(`SETEX ${cacheKey}`, err);
      });
    }

    return value;
  })();

  inFlight.set(cacheKey, execution);
  try {
    return await execution;
  } finally {
    inFlight.delete(cacheKey);
  }
}

export async function invalidateCache(...patterns: string[]): Promise<void> {
  for (const pattern of patterns) {
    const fullPattern = prefixed(pattern);
    invalidateMemory(fullPattern);

    if (!hasRedis || !redis || !isRedisCircuitClosed()) continue;

    if (!fullPattern.includes('*')) {
      redis.del(fullPattern).catch((err) => tripRedisCircuit(`DEL ${fullPattern}`, err));
      continue;
    }

    try {
      let cursor = 0;
      do {
        const [nextCursor, keys] = await redis.scan(cursor, {
          match: fullPattern,
          count: 100,
        });
        cursor = Number(nextCursor);
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } while (cursor !== 0);
    } catch (err) {
      tripRedisCircuit(`SCAN ${fullPattern}`, err);
    }
  }
}
