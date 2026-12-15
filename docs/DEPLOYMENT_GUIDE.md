# Production Deployment Guide

This guide covers building, configuring, migrating data into, and progressively switching traffic for the **Toy Hourse** microservices platform without downtime or destructive database changes.

---

## 1. Architecture Summary

| Service / Component | Workspace Package | Internal Port | Logical DB | Primary Responsibility |
|---|---|---|---|---|
| Next.js Storefront & Admin UI | `eco` (root) | `3000` | Read/BFF only | Storefront UI, SSR/ISR, NextAuth session bridge, Admin Dashboard |
| API Gateway | `@toyhourse/api-gateway` | `4000` | Stateless (`Redis`) | Rate limiting, JWT verification, correlation IDs, Strangler Fig routing |
| Auth Service | `@toyhourse/auth-service` | `4001` | `auth_db` | Registration, login, JWT signing, OTP reset, admin invites |
| User Service | `@toyhourse/user-service` | `4002` | `users_db` | Customer profiles, saved addresses, Expo push tokens, wishlist, customer stats |
| Catalog Service | `@toyhourse/catalog-service` | `4003` | `catalog_db` | Products, variants, categories, blogs, menu, pixel config, Redis cache-aside |
| Inventory Service | `@toyhourse/inventory-service` | `4004` | `inventory_db` | Atomic stock checks, timed reservations, commits, releases, expiration sweep |
| Order Service | `@toyhourse/order-service` | `4005` | `orders_db` | Server-side BDT pricing, shipping/courier settings, invoices, order state machine |
| Payment Service | `@toyhourse/payment-service` | `4006` | `payments_db` | Stripe PaymentIntents, raw-body HMAC webhooks, duplicate guard, refunds/reconcile |
| Promotion Service | `@toyhourse/promotion-service` | `4007` | `promotions_db` | Coupons validation & atomic `maxUses`-guarded claim/release |
| Notification Service | `@toyhourse/notification-service` | `4008` | `notifications_db` | In-app notification inbox, SMTP email, Expo Push, Telegram alerts |

Shared stateful infrastructure (`mongodb` replica set `rs0`, `redis`, `rabbitmq` with `definitions.json`, `prometheus`, `grafana`) runs inside the private `ecommerce-net` bridge network and binds to `127.0.0.1` only in Docker Compose.

---

## 2. Environment Configuration

Copy each `.env.example` from `infrastructure/env/` into its corresponding `.env` file (gitignored, never commit secrets):

- `infrastructure/env/api-gateway.env`
- `infrastructure/env/auth-service.env`
- `infrastructure/env/user-service.env`
- `infrastructure/env/catalog-service.env`
- `infrastructure/env/inventory-service.env`
- `infrastructure/env/order-service.env`
- `infrastructure/env/payment-service.env`
- `infrastructure/env/promotion-service.env`
- `infrastructure/env/notification-service.env`

Critical shared secrets across services:
1. `JWT_SECRET` — identical strong >= 32-character secret across Storefront, `api-gateway`, and `auth-service`.
2. `INTERNAL_SERVICE_SECRET` — identical strong >= 32-character HMAC secret across `api-gateway` and all 8 microservices (`REQUIRE_GATEWAY_SIGNATURE=true` in production).
3. `MONGODB_URI` — isolated logical DB per service (`auth_db`, `users_db`, `catalog_db`, `inventory_db`, `orders_db`, `payments_db`, `promotions_db`, `notifications_db`). Using least-privilege per-DB Atlas users is recommended in production.

---

## 3. Non-Destructive Data Backfill Sequence

Run dry-run checks first (`DRY_RUN=true`) before writing:

```bash
# Phase 4: Auth & Catalog
SOURCE_MONGODB_URI="..." AUTH_MONGODB_URI="..." CATALOG_MONGODB_URI="..." \
  node scripts/migrations/backfill-auth-catalog.mjs

# Phase 5: Inventory & Orders
SOURCE_MONGODB_URI="..." INVENTORY_MONGODB_URI="..." ORDERS_MONGODB_URI="..." \
  node scripts/migrations/backfill-inventory-orders.mjs

# Phase 6: Historical Stripe Transactions
SOURCE_MONGODB_URI="..." PAYMENTS_MONGODB_URI="..." \
  node scripts/migrations/backfill-payments.mjs

# Phase 8: Users (with order spend summary), Promotions & Notifications
SOURCE_MONGODB_URI="..." USERS_MONGODB_URI="..." PROMOTIONS_MONGODB_URI="..." NOTIFICATIONS_MONGODB_URI="..." \
  node scripts/migrations/backfill-users-promotions-notifications.mjs
```

---

## 4. Docker Compose Deployment & Progressive Strangler Fig Cutover

1. **Boot Infrastructure & Microservices:**
   ```bash
   docker compose --profile services --profile gateway --profile monitoring up -d --build
   ```
2. **Verify `/health` on All Services:**
   Check `http://127.0.0.1:4000/health` through `http://127.0.0.1:4008/health`, Prometheus targets (`http://127.0.0.1:9090/targets`), and Grafana (`http://127.0.0.1:3001`).
3. **Controlled Feature-Flag Cutover on `api-gateway`:**
   Enable services incrementally and monitor HTTP 5xx rates and latency in Grafana:
   1. `USE_CATALOG_SERVICE=true`
   2. `USE_AUTH_SERVICE=true` (and set `USE_AUTH_SERVICE=true` on Storefront NextAuth BFF)
   3. `USE_USER_SERVICE=true`
   4. `USE_INVENTORY_SERVICE=true` + `USE_ORDER_SERVICE=true`
   5. `USE_PROMOTION_SERVICE=true`
   6. `USE_PAYMENT_SERVICE=true`
   7. `USE_NOTIFICATION_SERVICE=true`

---

## 5. Kubernetes Readiness

Every backend container uses non-root UID `1001`, exposes stateless HTTP `/health` and `/metrics` endpoints on Fastify, supports graceful `SIGTERM` shutdown hooks (`enableShutdownHooks()` closing Mongo, Redis, and AMQP channels), and externalizes configuration strictly via environment variables — making translation to Kubernetes `Deployment`, `Service`, `Ingress`, `ConfigMap`, and `Secret` manifests straightforward without image changes.
