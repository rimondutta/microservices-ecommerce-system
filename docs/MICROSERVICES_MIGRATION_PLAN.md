# Microservices Migration Plan (10-Phase Incremental Roadmap)

**Principle**: Every phase leaves the application **100% runnable, testable, and backward-compatible**. Traffic shifts via the **Strangler Fig pattern** inside the API Gateway / Next.js BFF so no customer URL, checkout flow, or mobile endpoint breaks during migration.

---

## Phase Overview

| Phase | Name | Primary Outcome | Risk Level |
| :---: | :--- | :--- | :--- |
| **1** | Audit & Architecture Blueprint | Complete audit + 5 architecture/migration docs | Zero (Docs only) |
| **2** | Monorepo Foundation & Shared Packages | Turborepo + `pnpm` workspace (`apps/storefront`, `packages/contracts`, `config`, `logger`, `observability`) + Docker infra (Mongo, Redis, RabbitMQ) | Low |
| **3** | API Gateway & Immediate Monolith Hardening | NestJS+Fastify `api-gateway` + fix `/api/v1/orders`, CORS, forgot-password enumeration, mobile login casing | Low–Medium |
| **4** | Extract `auth-service` & `catalog-service` (+Search) | Independent Auth & Catalog NestJS services with shared JWT secret & Redis caching | Medium |
| **5** | Extract `inventory-service` & `order-service` | `inventory_db` atomic conditional reservation + `orders_db` authoritative checkout & invoice PDF | Medium–High |
| **6** | Extract `payment-service` & Distributed Checkout Saga | Stripe PaymentIntent + webhook idempotency + Saga state machine + reservation expiration | High |
| **7** | Integrate RabbitMQ & `notification-service` | Transactional Outbox + RabbitMQ durable queues + DLQ + Email/Telegram/Push/Sheets workers | Medium |
| **8** | Extract `user-service`, `promotion-service`, & AI BFF Refactor | User profiles/addresses/push tokens, coupon service, AI Order Agent calling Order/Catalog APIs | Medium |
| **9** | Caching, Observability & Performance Optimization | OpenTelemetry tracing, Prometheus + Grafana, Redis TCP + stampede protection, load testing (`k6`) | Low |
| **10** | Production Cutover & Verification | Dual-run shadow verification, DB ownership cutover, CI/CD pipelines, backup/DR drills | Medium |

---

## Detailed Phase Execution Steps

### Phase 1 — Existing Application Audit & Documentation (Current Phase)
- **Changes**: Create `docs/ARCHITECTURE_AUDIT.md`, `docs/SERVICE_BOUNDARIES.md`, `docs/MICROSERVICES_MIGRATION_PLAN.md`, `docs/DATABASE_MIGRATION_PLAN.md`, `docs/API_CONTRACTS.md`.
- **Verification**: Cross-check all documented paths, models, and endpoints against `src/`.
- **Rollback**: Remove `docs/` additions; zero code impact.

### Phase 2 — Monorepo Foundation & Shared Infrastructure
- **Changes**:
  - Introduce `pnpm-workspace.yaml` and `turbo.json` at repo root without breaking existing `apps/storefront` (preserving git history).
  - Create shared packages: `packages/contracts` (Zod DTOs + RabbitMQ event schemas), `packages/config` (env validation), `packages/logger` (Pino structured redacting logger), `packages/observability` (correlation ID + OpenTelemetry helpers).
  - Add `infrastructure/` Docker Compose stack for local MongoDB replica set (enabling transactions & change streams), Redis 7 (TCP), RabbitMQ (with management plugin behind localhost), Prometheus, and Grafana.
- **Verification**: `pnpm build`, `tsc --noEmit`, `npm test`, existing storefront runs identically.
- **Rollback**: Revert root workspace config; Next.js app continues building standalone.

---

## Current Hardening & Strangler Fig Status (Phase 0 Baseline Update)

- **Extracted Microservices Implemented & Unit-Tested (`apps/*`)**: `api-gateway` (`4000`), `auth-service` (`4001`), `user-service` (`4002`), `catalog-service` (`4003`), `inventory-service` (`4004`), `order-service` (`4005`), `payment-service` (`4006`), `promotion-service` (`4007`), `notification-service` (`4008`).
- **Remaining Remediation & Cutover Actions**:
  1. Harden unmigrated Next.js monolith endpoints (`admin/ai-settings`, `chat`, `admin/ai-settings/test`, `admin/invite`, `admin/users`, `ai/crypto`, `import-csv`, `products`, `admin/customers`, `proxy.ts`) so legacy fallback paths remain secure throughout cutover.
  2. Wire Next.js Storefront / Admin BFF callers (`USE_CATALOG_SERVICE`, `USE_USER_SERVICE`, Gateway proxy routing checks) safely behind verified feature flags without routing loops.
  3. Add regression tests for every fixed vulnerability and performance optimization (`tests/`) and record before/after metrics and final verification reports.

### Phase 3 — API Gateway & Pre-Extraction Security Fixes
- **Changes**:
  - Create `apps/api-gateway` (NestJS + Fastify): centralized `/health`, correlation ID (`X-Correlation-Id`), Redis rate limiting, CORS allowlist, JWT validation guard, and reverse proxy / BFF routing to monolith routes initially.
  - Fix high-risk monolith bugs before extraction:
    - Route `POST /api/v1/orders` through `createStoreOrder()` (fixes overselling & client-supplied `shippingCost`).
    - Unify CORS on `/api/products`, `/api/notifications`, `/api/mobile/push-token`.
    - Fix account enumeration in `/api/auth/forgot-password` and email normalization in `/api/auth/mobile/login`.
- **Verification**: Contract tests + `tests/security.test.mjs` + k6 smoke test against gateway.
- **Rollback**: Point storefront/DNS directly back to Next.js origin.

### Phase 4 — Extract `auth-service` and `catalog-service`
- **Changes**:
  - `apps/auth-service` (`auth_db`): handles login, register, Google token verification, OTP password reset, JWT issuance. NextAuth in `apps/storefront` delegates `authorize()` and OAuth signIn upsert to `auth-service` via internal service token.
  - `apps/catalog-service` (`catalog_db`): owns `Product`, `Category`, `VariationType`, `VariationValue`, `Review`, `BlogPost`, `MenuItem`, Cloudinary media upload/cleanup, and text search.
  - Maintain dual-read compatibility for `catalog` endpoints through `api-gateway`.
- **Verification**: Storefront SSR/ISR (`/` and `/products/[slug]`), Admin product CRUD, mobile login/register tests.
- **Rollback**: Flip `USE_AUTH_SERVICE=false` / `USE_CATALOG_SERVICE=false` feature flags at Gateway/BFF.

### Phase 5 — Extract `inventory-service` & `order-service`
- **Changes**:
  - `apps/inventory-service` (`inventory_db`): syncs initial stock from `Product`, provides `POST /internal/inventory/reserve`, `commit`, `release` using atomic conditional updates (`availableQty >= qty`) + `StockReservation` expiry TTL.
  - `apps/order-service` (`orders_db`): owns `Order`, `Counter`, pricing engine, courier tracking, and `@react-pdf/renderer` invoice generation. Uses `Idempotency-Key` header deduplication.
  - Catalog service listens to `STOCK_UPDATED` / `STOCK_RELEASED` (or queries inventory summary) so storefront product cards still display accurate `Stock Out` badges.
- **Verification**: Concurrency tests (10 parallel checkouts for 1 item), invoice PDF download auth tests (session + `guestAccessTokenHash`), order tracking masked PII tests.
- **Rollback**: Toggle Gateway order routing back to monolith `orderService.ts` (before DB split finalizes).

### Phase 6 — Extract `payment-service` & Checkout Saga
- **Changes**:
  - `apps/payment-service` (`payments_db`): owns `PaymentTransaction` and `WebhookEventLog`.
  - Checkout Saga flow:
    1. `order-service` validates cart against `catalog-service`, calculates authoritative BDT total, requests stock reservation from `inventory-service`, and saves `Order` (`paymentStatus: 'pending'`, `expiresAt: +15m`).
    2. For `card` orders, `order-service` creates an outbox/sync call to `payment-service` *with `orderId`* to create the Stripe `PaymentIntent` (preventing orphaned payments).
    3. Stripe webhook hits `api-gateway` -> `payment-service` -> verifies HMAC signature + amount + idempotency (`WebhookEventLog`) -> publishes `PAYMENT_SUCCEEDED` or `PAYMENT_FAILED` via Transactional Outbox.
    4. Compensation: On `PAYMENT_FAILED` or 15-minute reservation expiration, `order-service` cancels order and `inventory-service` releases reserved stock.
- **Verification**: Stripe CLI webhook replay tests, duplicate event ID tests, payment failure compensation tests, mismatched amount rejection test.
- **Rollback**: Route `/api/payment/*` back to monolith handlers.

### Phase 7 — RabbitMQ Event Backbone & `notification-service`
- **Changes**:
  - Provision durable RabbitMQ topic exchange (`ecommerce.events`), per-service durable queues, retry exchanges with TTL backoff (`5s`, `30s`, `5m`), and Dead Letter Queues (`*.dlq`).
  - Implement Transactional Outbox publisher relay in `order-service`, `payment-service`, `inventory-service`, and `catalog-service`.
  - `apps/notification-service` (`notifications_db`): consumes `ORDER_CREATED`, `ORDER_CONFIRMED`, `ORDER_STATUS_UPDATED`, `PASSWORD_RESET_REQUESTED` to execute SMTP emails, Expo Push notifications, Telegram admin alerts, and Google Sheets appends idempotently.
- **Verification**: Broker disconnect/reconnect recovery test, duplicate message delivery idempotency test, DLQ inspection test.
- **Rollback**: Fallback flag allows synchronous in-process notification call while RabbitMQ consumers are drained.

### Phase 8 — Extract `user-service`, `promotion-service`, & Refactor AI Modules
- **Changes**:
  - `apps/user-service` (`users_db`): owns profiles, addresses, Expo push tokens, and event-updated customer spend metrics (eliminating `users` -> `orders` `$lookup`).
  - `apps/promotion-service` (`promotions_db`): owns `Coupon` validation and atomic conditional `usedCount < maxUses` reservation/release.
  - Refactor AI Chatbot (`/api/chat`) and AI Order Agent (`src/lib/ai/orderAgent.ts`) to query `catalog-service` and create orders via `order-service` API instead of importing Mongoose models directly.
- **Verification**: Full E2E customer journey (browse -> AI chat -> coupon -> checkout -> webhook -> invoice -> account dashboard) + admin CRUD verification.

### Phase 9 — Redis Caching, Observability & Load Testing
- **Changes**:
  - Standardize Redis client (`ioredis` in NestJS services; Upstash/Redis compatible interface in Next.js BFF) removing stale per-pod L1 `Map` mismatch or bounding it with pub/sub invalidation.
  - Add OpenTelemetry trace propagation (`traceparent` + `X-Correlation-Id`) across Next.js -> API Gateway -> NestJS -> RabbitMQ -> Consumers.
  - Expose `/metrics` (Prometheus) and Grafana dashboards for HTTP p95 latency, Mongo pool saturation, Redis hit ratio, and RabbitMQ queue depth/DLQ count.
  - Update and run `tests/load/k6-load-test.js`.

### Phase 10 — Production Deployment & Final Verification
- **Changes**:
  - Finalize per-service production multi-stage `Dockerfile`s (non-root, `node:22-alpine`, `HEALTHCHECK`, `SIGTERM` graceful shutdown).
  - Configure GitHub Actions CI/CD (lint, typecheck, unit/integration/contract tests, container build & security scan).
  - Execute logical database ownership cutover (drop legacy cross-service DB read permissions) and verify backup/restore runbook.
