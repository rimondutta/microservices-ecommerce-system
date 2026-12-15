# Performance & Scalability Optimization Report

This document summarizes implemented database, caching, and API performance optimizations addressing the bottlenecks recorded in [PERFORMANCE_AUDIT.md](./PERFORMANCE_AUDIT.md).

---

## 1. Completed Optimizations

| ID | Target Endpoints / Modules | Root Cause | Implemented Fix | Expected Query / Cache Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **PERF-01** | `src/app/api/products/route.ts`, `src/app/api/store/products/route.ts`, `src/app/api/v1/products/route.ts` | Category filtering previously executed `Product.aggregate` with `$lookup` + `$unwind` over `categories` prior to `$match` on `category.slug`, bypassing `ProductSchema`'s `{ isPublished: 1, category: 1 }` compound index. | Resolved category slug first via `Category.findOne({ slug }).select('_id').lean()` (indexed unique lookup), then queried `Product.find({ isPublished: true, category: cat._id, ... })` with projections, `.lean()`, and compound index support. | Eliminates collection-wide join scans across `products`; leverages `Category.slug` unique index + `Product` `{ isPublished: 1, category: 1 }` index without redundant index creation. |
| **PERF-02** | `src/lib/cache.ts`, `src/lib/cache/invalidation.ts`, product list routes | Raw search query strings were embedded directly into cache keys (allowing L1 cache eviction flooding), and `withCache()` lacked single-flight request coalescing or circuit-breaker fallback on Redis errors. | Added `hashCacheKeyPart()` (SHA-256 16-char digest) and `160`-char key cap, skipped caching free-text searches > 80 chars, added `inFlight` Promise coalescing against cache stampedes, non-blocking `redis.setex` writes, `±10%` TTL jitter, and a 10s fail-open Redis circuit breaker. Added `api:products:*` invalidation to `invalidateProduct()`. | `PERF-02` unit test verified 10 concurrent cache misses coalesce into 1 origin fetch (`dbCalls === 1`) and circuit-break after 1 Redis failure without blocking responses. |
| **PERF-03** | `src/app/api/admin/customers/route.ts`, `apps/user-service/src/users/user.controller.ts`, `apps/user-service/src/users/user.service.ts` | `GET /api/admin/customers` previously executed an unpaginated `$lookup` across all customer and order documents. | Added bounded `page`/`limit` pagination (`default: 50, max: 100`) and stable `{ createdAt: -1, _id: -1 }` sorting. When `USE_USER_SERVICE=true`, delegates to `user-service` pre-projected read models (`ordersCount`, `totalSpent`, `lastOrderDate`). In monolith fallback mode, paginates (`$skip`/`$limit`) *before* `$lookup` and projects only `{ totalAmount, createdAt }` with lowercase email matching. | Caps per-request memory and join cardinality to at most 100 customer profiles per request. |
| **PERF-04** | `src/app/api/admin/products/import-csv/route.ts` | CSV rows were updated/created sequentially inside an unbounded per-row loop. | Enforced `2MB` / `500`-row limits, batch-queried existing slugs via `Product.find({ slug: { $in } })`, and executed chunked `Product.bulkWrite()` operations (100-op batches). | Reduces DB write round-trips from `2N` queries to `O(N / 100)` bulk operations. |

---

## 2. Notes on Live Load & Traffic Claims

- All optimizations above have been verified statically and through automated unit/integration tests (`pnpm test`, `turbo run test`).
- High-concurrency HTTP throughput and p50/p95/p99 latency baselines under production load depend on the target MongoDB Atlas cluster tier, Upstash/Redis plan, and container CPU/memory quotas, and should be benchmarked in staging with `k6` before scaling production traffic flags.
