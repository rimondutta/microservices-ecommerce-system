# API Contracts & Event Specifications

This document captures (A) the **existing public/private API contracts** that MUST remain backward-compatible for the web storefront, admin dashboard, and Expo mobile app, and (B) the **target internal microservice & RabbitMQ event contracts**.

---

## 1. Preserved External Contracts (Through API Gateway / Next.js BFF)

### 1.1 Authentication & User Profile
| Endpoint | Auth | Purpose & Contract Notes |
| :--- | :--- | :--- |
| `POST /api/auth/register` | Public (Auth rate limit) | `{ name, email, password }` -> `201 { success, data: { userId, name, email } }` |
| `POST /api/auth/mobile/login` | Public (Auth rate limit) | `{ email, password }` -> `200 { success, data: { token, user: { id, name, email, role } } }` |
| `POST /api/auth/mobile/google` | Public (Auth rate limit) | `{ accessToken }` -> `200 { success, data: { token, user } }` |
| `GET /api/auth/mobile/me` | Bearer JWT | Returns current user profile (`id, name, email, role, image`) |
| `PUT /api/auth/mobile/update-profile` | Bearer JWT | Updates profile fields |
| `POST /api/auth/forgot-password` | Public (Auth rate limit) | `{ email }` -> generic `200` (hardened against enumeration) + triggers OTP email |
| `POST /api/auth/verify-reset-otp` | Public (Auth rate limit) | Verifies 6-digit hashed OTP |
| `POST /api/auth/reset-password` | Public (Auth rate limit) | Updates bcrypt password hash |
| `GET/PUT/PATCH /api/users/profile` | Bearer JWT or NextAuth | Fetch profile+addresses / update `name,image` / change password |
| `GET/POST /api/users/addresses` & `PUT/DELETE /api/users/addresses/[addressId]` | Bearer JWT or NextAuth | CRUD for customer shipping addresses |

### 1.2 Catalog, Categories, Reviews & Storefront CMS
| Endpoint | Auth | Purpose & Contract Notes |
| :--- | :--- | :--- |
| `GET /api/products` | Public (Cached) | `{ success, data: Product[], meta: { page, limit, total, totalPages } }` (`category, tag, search, sort, page, limit, minPrice, maxPrice`) |
| `GET /api/products/[id]` & `GET /api/products/[id]/reviews` | Public | Single product & published reviews |
| `POST /api/products/[id]/reviews` | Authenticated | Submit review |
| `GET /api/store/products` & `GET /api/store/products/[slug]` | Public (Cached) | Supports `?ids=` (wishlist/cart resolution), `?category=`, `?search=` |
| `GET /api/v1/products` & `GET /api/v1/products/[slug]` | Public (Cached + ETag) | Versioned envelope `{ data, meta, error }` |
| `GET /api/products/last-updated` | Public | Cache-bust timestamp for mobile sync |
| `GET /api/categories`, `/api/store/categories`, `/api/v1/categories` | Public (Cached) | Active categories list |
| `GET /api/blogs`, `GET /api/blogs/[slug]`, `GET /api/menu`, `GET /api/settings/pixel` | Public | Editorial & storefront metadata |
| `GET/POST/PUT/DELETE /api/admin/products*`, `/api/admin/categories*`, `/api/admin/variation-*`, `/api/admin/reviews`, `/api/admin/blogs`, `/api/admin/menu*`, `/api/admin/upload` | Admin / Manager | Full catalog & media CMS (`upload` validates magic bytes before Cloudinary) |

### 1.3 Cart, Orders, Checkout, Coupons & Tracking
| Endpoint | Auth | Purpose & Contract Notes |
| :--- | :--- | :--- |
| `POST /api/store/coupons/validate` | Public | `{ code, orderTotal }` -> `{ valid, discountType, discountValue, discountAmount }` |
| `GET /api/settings/shipping` | Public (Cached) | Delivery rates & free-shipping thresholds |
| `POST /api/store/orders` | Public (Order rate limit) | Hardened order creation via `createStoreOrder()` -> `{ success, orderId, guestAccessToken, totalAmount }` |
| `POST /api/v1/orders` | Public (Order rate limit) | Migrated to call `order-service` authoritative pricing + atomic stock reservation -> `{ data: { orderId, message }, error }` |
| `GET /api/orders` & `GET /api/store/orders/user` & `GET /api/store/orders/[id]` | Bearer JWT / NextAuth | Customer order history (`mapped` mobile format vs web format) |
| `GET /api/orders/track` | Public (`?orderId=&phone=`) | Returns 5-step courier timeline; masks PII unless shipping phone matches |
| `GET /api/orders/[id]/invoice` | Admin / Owner / `?token=` | Streams PDF invoice; returns `404` on unauthorized access |
| `GET/PUT/DELETE /api/admin/orders*` & `POST .../invoice/regenerate` | Admin / Manager | Order fulfillment, courier assignment, status updates, PDF regeneration |
| `GET/POST/PUT/DELETE /api/admin/coupons`, `/api/admin/settings/shipping`, `/api/admin/settings/couriers` | Admin / Manager | Promotions & shipping/courier admin management |

### 1.4 Payments
| Endpoint | Auth | Purpose & Contract Notes |
| :--- | :--- | :--- |
| `POST /api/payment/create-intent` | Optional Auth | Supports `Idempotency-Key` header; creates Stripe PaymentIntent from server-calculated totals -> `{ success, clientSecret, paymentIntentId, totalAmount }` |
| `POST /api/payment/webhook` | Stripe Signature (`stripe-signature`) | Verifies HMAC-SHA256 raw body, checks amount & idempotency, transitions order to `paid` or restores stock on failure |

### 1.5 Notifications, Mobile & AI
| Endpoint | Auth | Purpose & Contract Notes |
| :--- | :--- | :--- |
| `GET /api/notifications`, `PATCH /api/notifications/read-all`, `GET .../unread-count`, `PATCH .../[id]/read` | Bearer JWT / NextAuth | Customer in-app notifications |
| `PATCH /api/mobile/push-token`, `GET /api/mobile/app-version` | Bearer JWT / Public | Expo push token registration & forced-update check |
| `GET/POST /api/chat`, `GET/POST /api/ai/order-agent`, `GET/POST /api/ai/suggest` | Public (AI rate limit) | AI chatbot & conversational order creation (calls `catalog-service` + `order-service` post-migration) |
| `GET/PUT /api/admin/ai-settings`, `POST /api/admin/ai-settings/test` | Admin / Manager | Encrypted AI provider config & health check |

---

## 2. Internal Microservice Contracts (Service-to-Service)

All internal HTTP calls between `api-gateway` and services include:
- `X-Correlation-Id`: UUID v4 propagated end-to-end
- `X-Internal-Service-Token`: Signed short-lived HMAC/JWT service credential (never exposed publicly)
- `Idempotency-Key`: Required on all mutating checkout, reservation, and payment operations

### 2.1 `inventory-service` Internal API
- `POST /internal/inventory/check` — Batch stock availability check for `{ items: [{ productId, variantId?, quantity }] }`.
- `POST /internal/inventory/reserve` — Requires `Idempotency-Key` + `orderId`. Atomically decrements `availableQty`, increments `reservedQty`, creates `StockReservation` (`TTL = 15m`). Returns `409 Conflict` with offending item if insufficient stock.
- `POST /internal/inventory/commit` — Converts `RESERVED` -> `COMMITTED` and increments `soldCount` on `PAYMENT_SUCCEEDED` / COD confirmation.
- `POST /internal/inventory/release` — Idempotent compensation (`RESERVED` -> `RELEASED`, restores `availableQty`).

### 2.2 `order-service` & `payment-service` Saga Contract
- `POST /internal/orders` — Validates catalog snapshot + shipping + coupon, reserves stock via `inventory-service`, persists `Order` (`pending`), writes `ORDER_CREATED` / `PAYMENT_REQUESTED` outbox event.
- `POST /internal/payments/intents` — Creates `PaymentTransaction` tied to `orderId`, calls Stripe API with `Idempotency-Key`, returns `clientSecret`.

---

## 3. RabbitMQ Asynchronous Event Contracts

**Exchange**: `ecommerce.events` (`topic`, `durable: true`)  
**Envelope Schema (`packages/contracts`)**:
```json
{
  "eventId": "uuid-v4",
  "eventType": "ORDER_CREATED",
  "version": "1.0",
  "occurredAt": "2026-12-12T14:00:00.000Z",
  "correlationId": "uuid-v4",
  "producer": "order-service",
  "payload": {}
}
```

| Event Type | Producer | Consumers | Key Payload Fields |
| :--- | :--- | :--- | :--- |
| `PRODUCT_CREATED` / `PRODUCT_UPDATED` | `catalog-service` | `inventory-service`, Cache Invalidator | `productId, slug, price, hasVariations, variants[{ id, sku, initialStock, isActive }]` |
| `ORDER_CREATED` | `order-service` | `notification-service` (COD/admin alert) | `orderId, userId, customerEmail, customerName, items[], totalAmount, shippingAddress, paymentMethod` |
| `PAYMENT_REQUESTED` | `order-service` | `payment-service` | `orderId, amount, currency, paymentMethod, idempotencyKey` |
| `PAYMENT_SUCCESS` | `payment-service` | `order-service`, `inventory-service` | `orderId, paymentTransactionId, providerIntentId, amount, paidAt` |
| `PAYMENT_FAILED` | `payment-service` | `order-service`, `inventory-service`, `notification-service` | `orderId, paymentTransactionId, reason` |
| `STOCK_RESERVED` | `inventory-service` | `catalog-service` (stock projection) | `orderId, reservationId, items[{ productId, variantId, qty, remainingQty }]` |
| `STOCK_RELEASED` | `inventory-service` | `catalog-service` | `orderId, reservationId, items[{ productId, variantId, qty, availableQty }]` |
| `ORDER_CONFIRMED` | `order-service` | `notification-service`, `user-service`, `promotion-service` | `orderId, invoiceNumber, userId, customerEmail, totalAmount, couponCode` |
| `ORDER_CANCELLED` | `order-service` | `inventory-service`, `notification-service`, `promotion-service` | `orderId, reason, couponCode, items[]` |
| `NOTIFICATION_REQUESTED` | `order-service`, `auth-service` | `notification-service` | `channel: email|push|telegram|sheets, template, recipient, data` |
| `ORDER_STATUS_UPDATED` | `order-service` | `notification-service` | `orderId, userId, customerEmail, fulfillmentStatus, courierStatus, trackingUrl` |

**Reliability Guarantees**:
- Outbox pattern guarantees atomic DB state change + event persistence.
- Consumers use `prefetch(10)`, manual `ack`/`nack`, retry queues with backoff, Dead Letter Queue (`*.dlq`), and a deduplication collection (`processed_events` keyed by `eventId`) for at-least-once idempotency.
