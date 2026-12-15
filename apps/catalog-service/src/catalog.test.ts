import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { createLogger } from '@toyhourse/logger';
import { ServiceMetricsRegistry } from '@toyhourse/observability';
import { loadCatalogEnv } from './config/catalog.env.js';
import {
  CatalogCacheService,
  type RedisCacheClientLike,
} from './cache/catalog-cache.service.js';
import { CatalogService } from './catalog/catalog.service.js';

const testEnv = loadCatalogEnv({
  NODE_ENV: 'test',
  PORT: '4003',
  MONGODB_URI: 'mongodb://localhost:27017/catalog_db',
  INTERNAL_SERVICE_SECRET: 'test-internal-secret-over-32-chars-long',
});

function createInMemoryCatalogDeps() {
  const products: Array<Record<string, unknown>> = [
    {
      _id: new mongoose.Types.ObjectId('507f1f77bcf86cd799439011'),
      title: 'Wooden Train Set',
      slug: 'wooden-train-set',
      price: 1200,
      inventory: 5,
      isPublished: true,
      hasVariations: false,
      variants: [],
      images: [{ url: 'https://res.cloudinary.com/demo/image/upload/train.jpg' }],
    },
  ];
  const outbox: Array<Record<string, unknown>> = [];

  const createCursor = (items: Array<Record<string, unknown>>) => ({
    populate() { return this; },
    select() { return this; },
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    lean: async () => items,
  });

  const mockConn = {
    models: {
      Product: {
        find: (filter: Record<string, unknown>) => {
          const filtered = products.filter((p) => {
            if (filter.isPublished !== undefined && p.isPublished !== filter.isPublished) return false;
            return true;
          });
          return createCursor(filtered);
        },
        findOne: (filter: Record<string, unknown>) => ({
          populate() { return this; },
          select() { return this; },
          lean: async () =>
            products.find(
              (p) =>
                (filter.slug && p.slug === filter.slug) ||
                (filter._id && String(p._id) === String(filter._id))
            ) || null,
        }),
        countDocuments: async () => products.length,
        create: async (doc: Record<string, unknown>) => {
          const created = { _id: new mongoose.Types.ObjectId(), ...doc };
          products.push(created);
          return created;
        },
        updateOne: async () => ({ modifiedCount: 1 }),
      },
      Category: {
        find: () => createCursor([]),
        findOne: () => ({ select: () => ({ lean: async () => null }) }),
      },
      VariationType: {},
      VariationValue: {},
      Review: {},
      BlogPost: { find: () => createCursor([]) },
      MenuItem: { find: () => createCursor([]) },
      StoreConfig: {
        findOne: () => ({ select: () => ({ lean: async () => null }), lean: async () => null }),
        updateOne: async () => ({ modifiedCount: 1 }),
      },
      OutboxEvent: {
        create: async (doc: Record<string, unknown>) => {
          outbox.push(doc);
          return doc;
        },
      },
    },
  } as unknown as mongoose.Connection;

  const logger = createLogger({ service: 'catalog-service', sink: () => {} });
  const cache = new CatalogCacheService(testEnv, logger);
  const service = new CatalogService(testEnv, logger, mockConn, cache);
  return { service, products, outbox };
}

test('CatalogService lists products, filters invalid batch IDs, and emits PRODUCT_CREATED outbox on admin create', async () => {
  const { service, outbox } = createInMemoryCatalogDeps();

  const listing = await service.listProducts({ page: '1', limit: '10' });
  assert.equal(listing.total, 1);
  assert.equal((listing.products[0] as unknown as { slug: string }).slug, 'wooden-train-set');

  const invalidIds = await service.listProducts({ ids: 'not-an-objectid,bad' });
  assert.equal(invalidIds.products.length, 0);

  const created = await service.adminCreateProduct({
    title: 'Solar Toy Car',
    slug: 'solar-toy-car',
    price: 850,
    hasVariations: true,
    variants: [
      { _id: new mongoose.Types.ObjectId(), sku: 'CAR-RED', price: 850, stock: 7, isActive: true },
      { _id: new mongoose.Types.ObjectId(), sku: 'CAR-BLU', price: 900, stock: 3, isActive: true },
    ],
    images: [{ url: 'https://res.cloudinary.com/demo/image/upload/car.jpg' }, { url: 'invalid-url' }],
  });

  assert.equal(created.success, true);
  assert.equal((created.data as unknown as { inventory: number }).inventory, 10);
  assert.equal((created.data as unknown as { images: unknown[] }).images.length, 1);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0]?.eventType, 'PRODUCT_CREATED');
});

test('CatalogCacheService coalesces stampedes, serves Redis hits, and fails open via circuit breaker', async () => {
  const logger = createLogger({ service: 'catalog-service', sink: () => {} });
  const metrics = new ServiceMetricsRegistry('catalog-service');
  const kv = new Map<string, string>();
  let failRedis = false;
  let redisGets = 0;

  const mockRedis: RedisCacheClientLike = {
    status: 'ready',
    connect: async () => {},
    ping: async () => 'PONG',
    get: async (k) => {
      redisGets += 1;
      if (failRedis) throw new Error('ECONNREFUSED Redis down');
      return kv.get(k) ?? null;
    },
    set: async (k, v) => {
      if (failRedis) throw new Error('ECONNREFUSED Redis down');
      kv.set(k, v);
      return 'OK';
    },
    scan: async () => ['0', Array.from(kv.keys())],
    del: async (...keys) => {
      keys.forEach((k) => kv.delete(k));
      return keys.length;
    },
    quit: async () => 'OK',
  };

  const cache = new CatalogCacheService(testEnv, logger, metrics, mockRedis);

  // Concurrent stampede: 8 parallel misses trigger only 1 DB fetch
  let dbCalls = 0;
  const fetcher = async () => {
    dbCalls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return { items: ['train'] };
  };

  const results = await Promise.all(
    Array.from({ length: 8 }, () => cache.getOrSet('catalog:list:1', 60, fetcher))
  );
  assert.equal(dbCalls, 1);
  assert.equal(results.length, 8);

  // Subsequent read hits Redis directly without DB call
  const hit = await cache.getOrSet('catalog:list:1', 60, fetcher);
  assert.deepEqual(hit, { items: ['train'] });
  assert.equal(dbCalls, 1);

  // Redis outage opens circuit breaker and degrades cleanly to fetcher
  failRedis = true;
  const getsBeforeOutage = redisGets;
  const fallback1 = await cache.getOrSet('catalog:item:99', 60, fetcher);
  assert.equal(dbCalls, 2);
  assert.deepEqual(fallback1, { items: ['train'] });

  // While circuit is open, subsequent calls fail fast without hitting dead Redis
  const fallback2 = await cache.getOrSet('catalog:item:100', 60, fetcher);
  assert.equal(dbCalls, 3);
  assert.equal(redisGets, getsBeforeOutage + 1);
  assert.deepEqual(fallback2, { items: ['train'] });

  const prom = metrics.toPrometheusText();
  assert.match(prom, /cache_operations_total\{operation="hit",service="catalog-service"\} 1/);
  assert.match(prom, /cache_operations_total\{operation="fallback",service="catalog-service"\} 1/);
});
