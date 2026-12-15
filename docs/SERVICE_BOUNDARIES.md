# Service Boundaries & Domain Decomposition

This document defines the pragmatic service boundaries derived directly from the audited `Toy Hourse` repository (`src/models/`, `src/lib/`, `src/app/api/`). Following Critical Rule 8 (*"Do not create unnecessary microservices"*), domains are grouped by **data ownership, rate of change, consistency requirements, and scaling profile**—avoiding empty or artificially split services.

---

## 1. Boundary Overview

```
                    ┌──────────────────────────────────────────┐
                    │   Clients: Next.js Storefront / Admin    │
                    │            Expo React Native App         │
                    └────────────────────┬─────────────────────┘
                                         │ HTTPS
                                         ▼
                    ┌──────────────────────────────────────────┐
                    │       API Gateway (NestJS/Fastify)       │
                    │  Auth Guard · Rate Limit · Correlation   │
                    │  CORS · Routing · Response Aggregation   │
                    └──┬────┬────┬────┬────┬────┬────┬────┬────┘
                       │    │    │    │    │    │    │    │
       ┌───────────────┘    │    │    │    │    │    │    └───────────────┐
       ▼                    ▼    ▼    ▼    ▼    ▼    ▼                    ▼
┌─────────────┐  ┌──────────┐ ┌─────────┐ ┌─────────┐ ┌───────────┐ ┌──────────────┐
│Auth Service │  │   User   │ │ Catalog │ │Inventory│ │   Order   │ │   Payment    │
│  (auth_db)  │  │ (users_db│ │(+Search)│ │(inv_db) │ │(+Promo/Inv│ │(payments_db) │
└─────────────┘  └──────────┘ └─────────┘ └─────────┘ │  Saga)    │ └──────┬───────┘
                                                      └─────┬─────┘        │
                                                            │   RabbitMQ   │
                                                            ▼              ▼
                                                    ┌──────────────────────────┐
                                                    │   Notification Service   │
                                                    │  (notifications_db)      │
                                                    │ Email · Push · TG · Sheet│
                                                    └──────────────────────────┘
```

---

## 2. Core Microservices (NestJS + Fastify)

### 2.1 `api-gateway`
- **Responsibility**: Single public ingress for mobile clients and Next.js BFF calls. Handles JWT verification, RBAC policy checks, Redis-backed rate limiting, CORS (`MOBILE_ALLOWED_ORIGINS`), `X-Correlation-Id` injection, request size caps, and versioned routing (`/api/v1/*`, `/api/store/*`, `/api/admin/*` proxy).
- **Database**: None (stateless; uses Redis for rate-limiting and short-lived JWKS/revocation checks).

### 2.2 `auth-service` (`auth_db`)
- **Owned Data**: `AuthUser` credentials (`email`, `passwordHash`, `role`, `oauthProvider`, `resetOtpHash/ExpiresAt/Attempts/RequestedAt`), refresh/session revocation list (`RefreshToken`).
- **Existing Code Replaced**:
  - `src/lib/auth.ts`, `src/lib/jwt-secret.ts`, `src/lib/mobile-auth.ts`
  - `/api/auth/register`, `/api/auth/forgot-password`, `/api/auth/verify-reset-otp`, `/api/auth/reset-password`, `/api/auth/mobile/login`, `/api/auth/mobile/google`, `/api/admin/invite`
- **Auth Compatibility**: Issues standardized HS256/RS256 JWTs compatible with both NextAuth session callbacks (via BFF) and Expo Bearer auth (`30d` or access+refresh). Emits `USER_REGISTERED` and `PASSWORD_RESET_REQUESTED` events.

### 2.3 `user-service` (`users_db`)
- **Owned Data**: `UserProfile` (`userId` = canonical ID from `auth_db`, `name`, `email`, `image`, `addresses[]`, `expoPushTokens[]`, `wishlistProductIds[]`), customer summary read-model (`ordersCount`, `totalSpent`, `lastOrderDate` updated asynchronously via `ORDER_CONFIRMED`).
- **Existing Code Replaced**:
  - `src/app/api/users/profile/*`, `src/app/api/users/addresses/*`, `src/app/api/auth/mobile/me`, `src/app/api/auth/mobile/update-profile`, `src/app/api/mobile/push-token`, `src/app/api/admin/customers`, `src/app/api/admin/users`, `src/app/api/admin/profile`.
- **Note on Wishlist & Customer Aggregation**: Replaces the cross-database `$lookup` in `/api/admin/customers` by projecting order stats from RabbitMQ events into `users_db`, and optionally adds server-synced wishlist persistence.

### 2.4 `catalog-service` (`catalog_db`) — *Includes Search & Storefront Content*
- **Owned Data**: `Product`, `Category`, `VariationType`, `VariationValue`, `Review`, `BlogPost`, `MenuItem`, plus read-only storefront display settings (`pixel`, `lastUpdated`).
- **Existing Code Replaced**:
  - `/api/products*`, `/api/store/products*`, `/api/v1/products*`, `/api/categories`, `/api/store/categories`, `/api/v1/categories`, `/api/blogs*`, `/api/menu`, `/api/settings/pixel`
  - Admin CRUD: `/api/admin/products*` (including CSV import/export), `/api/admin/categories*`, `/api/admin/variation-*`, `/api/admin/reviews`, `/api/admin/blogs`, `/api/admin/menu*`, `/api/admin/upload` (Cloudinary + `imageValidator`).
- **Why Search stays inside Catalog (for now)**: Current search uses MongoDB `$text` + escaped regex + Redis caching (`src/lib/cache/search.ts`). Keeping Search inside Catalog Service eliminates out-of-sync search index pipelines while preserving clean `/catalog/search` routes for future extraction to Meilisearch/OpenSearch if SKU count exceeds ~50k.
- **Events Emitted**: `PRODUCT_CREATED`, `PRODUCT_UPDATED`, `PRODUCT_DELETED`, `CATEGORY_UPDATED`.

### 2.5 `inventory-service` (`inventory_db`)
- **Owned Data**: `StockItem` (`productId`, `variantId` nullable, `sku`, `availableQty`, `reservedQty`, `soldCount`, `lowStockThreshold`), `StockReservation` (`reservationId`, `orderId`, `items[]`, `status`: `RESERVED | COMMITTED | RELEASED | EXPIRED`, `expiresAt` with TTL / sweeper).
- **Why Split from Catalog**: Catalog (`title`, `images`, `descriptions`, `variants` metadata) is heavily read-cached (CDN/ISR/Redis 60s–300s), whereas stock mutates on every checkout/cancellation and requires strict atomic conditional writes (`availableQty >= qty`), idempotency keys, and reservation expiration without busting catalog caches unnecessarily.
- **Existing Code Replaced**: Atomic stock decrement/rollback in `src/lib/orderService.ts` and `restoreOrderInventory()`.
- **Events Emitted**: `STOCK_RESERVED`, `STOCK_RESERVATION_FAILED`, `STOCK_COMMITTED`, `STOCK_RELEASED`, `STOCK_LOW`.

### 2.6 `order-service` (`orders_db`) — *Includes Saga Orchestration, Courier Tracking & PDF Invoice*
- **Owned Data**: `Order`, `Counter` (`invoice_YYYY`), `OutboxEvent` (Transactional Outbox), `IdempotencyRecord`, plus **Promotions & Shipping Rules** (`Coupon`, `ShippingConfig`, `CourierConfig`)—or see §2.8 for Promotion extraction.
- **Existing Code Replaced**:
  - `src/lib/orderService.ts`, `src/lib/pricing.ts`, `src/lib/courier.ts`, `src/lib/invoice/*`
  - `/api/orders*`, `/api/store/orders*`, `/api/v1/orders`, `/api/admin/orders*`, `/api/admin/settings/shipping`, `/api/admin/settings/couriers`, `/api/settings/shipping`.
- **Responsibilities**:
  - Authoritative server-side price/shipping/coupon calculation (using cached catalog prices/rules, never trusting client amounts).
  - Distributed Checkout Saga orchestration (`PENDING_RESERVATION` -> `PENDING_PAYMENT` -> `CONFIRMED` / `CANCELLED`).
  - Sequential invoice numbering & PDF generation (`@react-pdf/renderer`), courier consignment tracking, and secure guest token verification (`guestAccessTokenHash`).
- **Events Emitted**: `ORDER_CREATED`, `PAYMENT_REQUESTED`, `ORDER_CONFIRMED`, `ORDER_STATUS_UPDATED`, `ORDER_CANCELLED`.

### 2.7 `payment-service` (`payments_db`)
- **Owned Data**: `PaymentTransaction` (`transactionId`, `orderId`, `provider`: `stripe | cod | bkash`, `providerIntentId`, `amount`, `currency`, `status`, `idempotencyKey`, `refunds[]`), `WebhookEventLog` (processed Stripe `event.id` deduplication), `OutboxEvent`.
- **Existing Code Replaced**: `/api/payment/create-intent`, `/api/payment/webhook` (`stripe` SDK integration).
- **Fixes Applied During Extraction**:
  - Enforces currency consistency (BDT/USD explicit conversion or BDT minor units where supported) and ties every `PaymentIntent` to a pending `orderId` + `reservationId` created *first* by `order-service`.
  - Guarantees idempotent webhook processing via unique `stripeEventId` constraint in `payments_db`.
- **Events Emitted**: `PAYMENT_SUCCEEDED`, `PAYMENT_FAILED`, `PAYMENT_REFUNDED`.

### 2.8 `promotion-service` (`promotions_db`) *(Phase 8 — Optional / Deferrable until Campaign Growth)*
- **Owned Data**: `Coupon` (atomic conditional redemption `usedCount < maxUses`), future campaign/discount rules.
- **Migration Strategy**: In Phase 5, `Coupon` validation and atomic `$inc` with `maxUses` guard are stabilized alongside `Order` pricing. In Phase 8, `Coupon` extracts cleanly into `promotion-service` with `/promotions/validate` and `COUPON_REDEEMED`/`COUPON_RELEASED` Saga compensation.

### 2.9 `notification-service` (`notifications_db`)
- **Owned Data**: `Notification` (in-app inbox), `NotificationLog` (idempotent delivery ledger keyed by `eventId + channel`), `Outbox`/`DLQ` tracking.
- **Existing Code Replaced**:
  - `src/lib/nodemailer.ts`, `src/lib/telegram.ts`, `src/lib/push.ts` (`expo-server-sdk`), `src/lib/googleSheets.ts`
  - `/api/notifications*`
- **Why Dedicated Worker Service**: Email SMTP, Telegram HTTP calls, Expo Push chunks, and Google Sheets JWT+REST appends are slow external I/O (100ms–5s) that previously ran unawaited in Vercel lambdas. As a RabbitMQ consumer, `notification-service` provides reliable retries with exponential backoff, idempotency, and DLQ handling with zero checkout latency impact.

---

## 3. Modules Retained in Storefront / BFF (Not Extracted as Separate Services)

| Module | Location in Monolith | Placement Decision & Rationale |
| :--- | :--- | :--- |
| **Next.js Storefront & Admin UI** | `src/app/(main)/*`, `src/app/(dashboard)/admin/*`, `src/components/*` | Stays in `apps/storefront` (Next.js App Router + BFF). Preserves all URLs, SEO, ISR, and UX. |
| **Client Cart & Wishlist** | `src/store/cartStore.ts`, `src/store/wishlistStore.ts` | Currently 100% client `localStorage`. No empty `cart-service` created unless server-side cross-device cart sync is explicitly added (then backed by Redis in `cart-service` or `user-service`). |
| **AI Chatbot & Order Agent** | `src/lib/ai/*`, `AiSettings`, `AiOrderSession`, `/api/chat`, `/api/ai/*`, `/api/admin/ai-settings*` | Stays in a dedicated Next.js AI BFF / optional `ai-service` calling `catalog-service` (search) and `order-service` (order creation) over internal Gateway/HTTP APIs rather than direct MongoDB writes. |

---

## 4. Cross-Service Data Ownership Matrix

| Business Capability | Owning Service | Database | External Entities Referenced Only By ID |
| :--- | :--- | :--- | :--- |
| Credentials, OAuth, Reset OTP | `auth-service` | `auth_db` | — |
| Profiles, Addresses, Push Tokens | `user-service` | `users_db` | `userId` (from `auth_db`) |
| Products, Variants Metadata, Categories, Reviews, CMS | `catalog-service` | `catalog_db` | `userId` (on `Review`) |
| Available Stock, Reservations, Sold Counts | `inventory-service` | `inventory_db` | `productId`, `variantId`, `orderId` |
| Orders, Invoices, Couriers, Shipping Config | `order-service` | `orders_db` | `userId`, `productId`, `variantId`, `paymentTransactionId` |
| Stripe Intents, Webhooks, Refunds | `payment-service` | `payments_db` | `orderId`, `userId` |
| Coupons & Discount Campaigns | `promotion-service` | `promotions_db` | `orderId`, `userId` |
| Emails, Expo Push, Telegram, Google Sheets | `notification-service` | `notifications_db` | `userId`, `orderId` |
