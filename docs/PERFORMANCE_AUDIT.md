# Performance & Scalability Audit Baseline (Phase 0 Discovery)

This document details database, caching, Next.js runtime, and distributed workload bottlenecks identified in Phase 0 discovery.

---

## 1. Identified Bottlenecks

| ID | Impact | Location | Bottleneck Details | Optimization Target |
| :--- | :--- | :--- | :--- | :--- |
| **PERF-01** | **High** | `src/app/api/products/route.ts` (`L82-L121`) | Category filtering executes `Product.aggregate` with `$lookup` (`categories`) + `$unwind` across the entire collection **before** `$match`, bypassing `ProductSchema`'s `{ isPublished: 1, category: 1 }` compound index (`src/models/Product.ts` L135). | Pre-resolve `Category.findOne({ slug: categorySlug }).select('_id').lean()` and execute an indexed `Product.find({ isPublished: true, category: cat._id, ... })` query. |
| **PERF-02** | **Medium** | `src/app/api/products/route.ts` (`L76`), `src/lib/cache.ts` (`L39-L131`) | Unsanitized raw `searchQuery` strings are embedded verbatim in cache keys (`api:products:list:...`), allowing cache-key flooding and eviction of the 500-entry L1 map. Additionally, `withCache` lacks single-flight stampede coalescing and blocks responses on `await redis.setex(...)`. | Normalize & SHA-256 hash long search keys; bypass cache for high-cardinality free-text queries; add single-flight Promise coalescing, non-blocking Redis writes, and Redis circuit breaker in `src/lib/cache.ts` (matching `CatalogCacheService`). |
| **PERF-03** | **Medium** | `src/app/api/admin/customers/route.ts` (`L19-L45`) | Executes an unpaginated cross-collection `$lookup` (`users` -> `orders` matching `customerEmail`), causing heavy joins and memory spikes as orders scale. | Implement bounded pagination + stable sorting and delegate/read customer summaries (`ordersCount`, `totalSpent`, `lastOrderDate`) from `user-service` (`users_db`). |
| **PERF-04** | **Medium** | `src/app/api/admin/products/import-csv/route.ts` | Processes CSV rows sequentially one-by-one inside loops rather than bounded chunked `bulkWrite` batches. | Use chunked validation and `bulkWrite` batching with bounded row limits. |

---

## 2. Verified Baseline Optimizations

- **Database Indexes (`src/models/Product.ts`, `Category.ts`, `Order.ts`)**: `ProductSchema` has 7 active compound/text indexes; `CategorySchema` has unique `slug`/`name` + `{ isActive: 1 }`; `OrderSchema` indexes `createdAt`, `fulfillmentStatus`, `paymentStatus`, `userId`, and `shippingAddress.phone`.
- **Microservice Redis Cache (`apps/catalog-service/src/cache/catalog-cache.service.ts`)**: Already implements `v1:` versioned keys, single-flight coalescing, `SCAN` invalidation, Prometheus counters, and a 10-second fail-open circuit breaker.
- **Next.js Delivery (`next.config.ts`, `src/app/layout.tsx`)**: Standalone Docker build, AVIF/WebP formatting, responsive `deviceSizes`, 1-year `minimumCacheTTL`, `immutable` caching on `/video`, `/images`, `/fonts`, `optimizePackageImports` tree-shaking, `display: "swap"` Google Fonts, and Cloudinary DNS preconnect.
- **Telemetry**: Low-cardinality normalized route labels (`/:id`, `/:uuid`, `/:num`), W3C `traceparent` child spans, and Prometheus alert rules (`alert.rules.yml`) + Grafana dashboard (`ecommerce-overview.json`).
