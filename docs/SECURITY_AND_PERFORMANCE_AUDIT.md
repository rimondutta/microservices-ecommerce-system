# Security & Performance Audit Report (Phase 10 Verification)

---

## 1. Security Controls Implemented & Verified

1. **Zero Public Exposure of Internal Microservices & Stateful Brokers**
   - `docker-compose.yml` binds MongoDB (`27017`), Redis (`6379`), RabbitMQ (`5672`/`15672`), Prometheus (`9090`), Grafana (`3001`), and microservices (`4001`–`4008`) strictly to `127.0.0.1` for local administration; only `api-gateway` (`4000`) and Storefront (`3000`) serve external ingress.
   - All microservices enforce `InternalGatewayGuard` (HMAC-SHA256 signature verification via `x-internal-service-token` + `x-internal-timestamp` replay window when `REQUIRE_GATEWAY_SIGNATURE=true`), and admin routes additionally enforce `AdminRoleGuard`.
   - `api-gateway` strips incoming spoofed internal identity/HMAC headers before authenticating `Authorization: Bearer` tokens with `jose` and re-signing downstream internal requests.

2. **Authentication, Password Reset & CORS Hardening**
   - `auth-service` normalizes email addresses case-insensitively, hashes passwords with `bcryptjs`, locks public registration roles strictly to `customer`, enforces constant-response messaging on `/api/auth/forgot-password` (preventing email enumeration), and caps OTP verification attempts.
   - Replaced hardcoded wildcard `*` CORS headers on mobile push/notification routes with `MOBILE_ALLOWED_ORIGINS` allowlist filtering (`getCorsHeaders` / `handleCorsPreflight`).

3. **Authoritative Pricing, Concurrency & Webhook Security**
   - `order-service` never accepts client unit prices, shipping fees, or totals: unit/variant prices are fetched from `catalog-service`, shipping rates from `Settings`, coupons atomically claimed under `maxUses === 0 || usedCount < maxUses`, and guest access verified via SHA-256 `guestAccessTokenHash`.
   - `inventory-service` prevents overselling using conditional `$gte` stock reservation updates, sorted item lock ordering, multi-item compensation rollbacks, and `idempotencyKey` deduplication.
   - `payment-service` preserves unaltered `req.rawBody` bytes in Fastify for `stripe-signature` verification, rejects mismatched `amount_received !== expectedCents` (`AMOUNT_MISMATCH`), deduplicates `event.id` via `ProcessedWebhookEvent`, and reuses pending intents on duplicate checkout retries.

4. **Container & Input Hardening**
   - Every service Dockerfile runs as an unprivileged non-root OS user (`UID 1001`) with healthchecks, Fastify `@fastify/helmet`, strict request body limits, Zod startup env validation (`@toyhourse/config`), ReDoS-safe regex escaping & ObjectId validation (`@toyhourse/validation`), and automated secret redaction in `@toyhourse/logger`.

5. **Automated Dependency & Static Checks**
   - `pnpm audit --audit-level=high`: **0 known vulnerabilities found**.
   - `pnpm run lint` across the legacy monolith frontend shows **31 pre-existing UI errors / 28 warnings** in untouched React/dashboard files (e.g., `react-hooks/refs`, `react-hooks/set-state-in-effect`); scoped ESLint on all modified Next.js API routes and `src/lib/auth.ts` passes with **0 errors and 0 warnings**.

---

## 2. Performance & Resilience Safeguards

1. **Redis Cache-Aside with Single-Flight Stampede Protection & Circuit Breaker**
   - `CatalogCacheService` (`catalog-service`) coalesces concurrent identical cache misses into a single MongoDB fetch, uses `v1:` versioned cache keys with `SCAN`-based pattern invalidation, and opens a `10s` circuit breaker on Redis errors so outages degrade immediately to MongoDB without request stalls.
2. **Database & Payload Optimization**
   - Independent database connection pooling per microservice via `createServiceMongoConnection`, compound indexes across orders, stock reservations, outbox events, processed events, and notifications, plus bounded `page`/`limit` pagination.
   - `ETag` + `Cache-Control` response headers on `/api/v1/products` and `/api/v1/products/:slug`.
3. **Observability & Low-Cardinality Metrics**
   - W3C `traceparent` + `x-correlation-id` propagation across gateway, HTTP internal calls, and RabbitMQ consumers.
   - `normalizeRouteForMetrics` bounds Prometheus metric cardinality (`/:id`, `/:uuid`, `/:num`), with Prometheus alerts (`alert.rules.yml`) and Grafana dashboards (`ecommerce-overview.json`) configured.

*(Capacity note: Load limits are not claimed beyond observed local unit/integration checks; production throughput benchmarking against target infrastructure should be executed using `tests/load/k6-load-test.js` under staging load.)*
