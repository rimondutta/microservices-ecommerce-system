# Microservices Migration & Strangler Fig Report

This report documents the implemented NestJS + Fastify microservices workspace, Gateway routing architecture, internal service authentication, and Strangler Fig migration status.

---

## 1. Active Monorepo Workspace Topology

- **Storefront / Next.js BFF (`src/`)**: Next.js 16.5.1 (Turbopack, React 19, standalone output, 91 static/dynamic routes).
- **API Gateway (`apps/api-gateway`)**: NestJS + Fastify edge router (`PORT=4000`) with origin allowlist CORS, Redis/in-memory rate-limiting tiers (`auth`, `order`, `ai`, `upload`, `global`), Bearer JWT verification (`jose`), correlation ID propagation (`x-correlation-id`), inbound `x-internal-*` stripping, and HMAC-SHA256 internal request signing.
- **8 Independently Deployable Domain Services (`apps/*`)**:
  - `auth-service` (`4001`, `auth_db`): Registration, login, mobile Google OAuth verification, OTP password reset, JWT issuance.
  - `user-service` (`4002`, `users_db`): Profiles, addresses, Expo push tokens, wishlists, paginated admin customer/staff endpoints, RabbitMQ order summary projection.
  - `catalog-service` (`4003`, `catalog_db`): Products, categories, variations, reviews, blogs, menu, Redis `CatalogCacheService` with single-flight + circuit breaker.
  - `inventory-service` (`4004`, `inventory_db`): Atomic conditional stock reservation (`availableQty >= qty`), release, and TTL expiration.
  - `order-service` (`4005`, `orders_db`): Authoritative pricing engine, `Idempotency-Key` checkout orchestration, order state transitions, PDF invoices.
  - `payment-service` (`4006`, `payments_db`): Stripe PaymentIntent creation, raw-body webhook signature verification, `WebhookEventLog` deduplication, Saga payment state transitions.
  - `promotion-service` (`4007`, `promotions_db`): Coupon validation and atomic conditional redemption/release.
  - `notification-service` (`4008`, `notifications_db`): Durable RabbitMQ consumers for SMTP emails, Telegram alerts, Expo push notifications, and Google Sheets sync.
- **7 Shared Workspace Packages (`packages/*`)**:
  - `contracts`, `config`, `logger`, `observability`, `messaging`, `service-kit`, `validation` (expanded with `ssrf.ts` URL/DNS/header guards).

---

## 2. Strangler Fig Bridge & Feature Flag Wiring

- Feature flags documented cleanly in `.env.example` and validated at startup by `apps/api-gateway/src/config/gateway.env.ts` and `infrastructure/env/check-env.mjs`:
  - `USE_AUTH_SERVICE`, `USE_USER_SERVICE`, `USE_CATALOG_SERVICE`, `USE_INVENTORY_SERVICE`, `USE_ORDER_SERVICE`, `USE_PAYMENT_SERVICE`, `USE_PROMOTION_SERVICE`, `USE_NOTIFICATION_SERVICE`.
- **Internal Service Communication Helper (`src/lib/internal-service.ts`)**: Shared signer used by Next.js BFF endpoints (e.g., `src/app/api/admin/customers/route.ts` when `USE_USER_SERVICE=true`) to forward authenticated NextAuth session identity and canonical HMAC-SHA256 signatures compatible with `InternalGatewayGuard`.
- **Rate-Limiting Parity**: Both `src/proxy.ts` and `apps/api-gateway/src/routing/route-resolver.ts` enforce `auth`-tier limits across login, Google mobile OAuth, password reset, invite, and `/api/auth/accept-invite`.

---

## 3. Rollback & Cutover Guidance

- Keep all `USE_*_SERVICE=false` in initial staging/production boot until MongoDB service databases and RabbitMQ consumers are provisioned and health-checked (`/health`).
- Cut over traffic incrementally one domain at a time (`USE_AUTH_SERVICE` -> `USE_CATALOG_SERVICE` -> `USE_USER_SERVICE` -> checkout Saga services), monitoring Prometheus/Grafana error rates (`monitoring/`) before flipping additional flags.
- Any domain flag can be rolled back immediately to `false` to restore monolith Next.js API execution with zero URL or contract changes.
