# Architecture Audit — Toy Hourse E-Commerce Platform

**Repository**: `ecommerce-app-v1` (package: `eco@0.1.0`)  
**Audit Date**: 2026-12-12  
**Scope**: Complete forensic audit of the existing Next.js modular monolith prior to incremental microservices extraction.

---

## 1. Executive Summary

The existing application (`Toy Hourse`) is a feature-rich, production-deployed Next.js 16.4.6 full-stack e-commerce monolith serving:
1. **Web Storefront** (`src/app/(main)/*`) — ISR-cached home/product pages, cart/wishlist drawers, guest & authenticated checkout, order tracking, PDF invoices, blogs, and an AI shopping chatbot + conversational AI Order Agent.
2. **Admin Dashboard** (`src/app/(dashboard)/admin/*`) — Role-gated (`admin`, `manager`) management for products, variations, categories, orders, couriers, coupons, reviews, customers, media, navigation menus, shipping/pixel settings, and encrypted AI provider settings.
3. **Mobile App Backend** (`/api/auth/mobile/*`, `/api/orders`, `/api/products`, `/api/notifications/*`, `/api/mobile/*`) — JWT Bearer REST API consumed by an Expo React Native mobile client.

The codebase already includes solid foundational engineering (atomic conditional stock decrement in `src/lib/orderService.ts`, server-side pricing validation in `src/lib/pricing.ts`, Stripe webhook HMAC verification, Upstash Redis rate limiting & L1/L2 caching, magic-byte upload validation, and AES-256-GCM encryption for stored AI API keys). However, because all domains execute inside a single Next.js runtime sharing one MongoDB database, there are **critical reliability, security, coupling, and scaling gaps** that must be understood and addressed during migration.

---

## 2. Current Technology Stack & Runtime

| Layer | Observed Implementation | Key Files |
| :--- | :--- | :--- |
| **Framework** | Next.js `16.4.6` (App Router, `output: "standalone"`, `serverExternalPackages: ['@react-pdf/renderer']`) | [next.config.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/next.config.ts), [package.json](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/package.json) |
| **UI & State** | React `19.2.4` / `19.3.1`, Tailwind CSS `4`, Framer Motion `14.14.0`, GSAP, Zustand `5.1.0` (`persist` to `localStorage`) | [src/store/cartStore.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/store/cartStore.ts), [src/store/wishlistStore.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/store/wishlistStore.ts) |
| **Database** | MongoDB Atlas via Mongoose `9.12.1` (single connection singleton, `maxPoolSize` 10–50, `bufferCommands: false`) | [src/lib/db.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/db.ts), `src/models/*.ts` (15 models) |
| **Authentication** | Dual auth: NextAuth `4.24.14` (JWT 7d cookie, Credentials + Google OAuth) + Mobile HS256 JWT (`jsonwebtoken` 30d signed / `jose` verified) | [src/lib/auth.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/auth.ts), [src/lib/mobile-auth.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/mobile-auth.ts), [src/lib/resolve-user-session.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/resolve-user-session.ts) |
| **Caching & Rate Limit** | Upstash Redis REST (`@upstash/redis`, `@upstash/ratelimit`) + process-local L1 `Map` (`MAX_MEMORY_ENTRIES = 500`) + Next.js ISR (`revalidate = 60`) | [src/lib/redis.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/redis.ts), [src/lib/cache.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/cache.ts), [src/lib/cache/redis-cache.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/cache/redis-cache.ts), [src/lib/ratelimit.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/ratelimit.ts) |
| **Payments** | Stripe `23.2.0` (`PaymentIntent` + webhook handler) + COD + bKash enum | [src/app/api/payment/create-intent/route.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/app/api/payment/create-intent/route.ts), [src/app/api/payment/webhook/route.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/app/api/payment/webhook/route.ts) |
| **Media & PDFs** | Cloudinary `2.11.0` + `sharp` magic-byte validator + `@react-pdf/renderer` `4.9.0` (on-the-fly PDF generation) | [src/lib/cloudinary.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/cloudinary.ts), [src/lib/imageValidator.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/imageValidator.ts), [src/lib/invoice/generateInvoicePdf.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/invoice/generateInvoicePdf.ts) |
| **Notifications & Sync** | Nodemailer `10.6.1` (SMTP), Telegram Bot API, Expo Push SDK `7.0.0`, Google Sheets REST API (`node:crypto` RS256 JWT + `fetch`) | [src/lib/nodemailer.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/nodemailer.ts), [src/lib/telegram.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/telegram.ts), [src/lib/push.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/push.ts), [src/lib/googleSheets.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/googleSheets.ts) |
| **AI Features** | Vercel AI SDK (`ai` `7.0.179`, `@ai-sdk/openai`, `@ai-sdk/react`) supporting Gemini, OpenRouter, and Custom OpenAI-compatible endpoints | [src/app/api/chat/route.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/app/api/chat/route.ts), [src/lib/ai/orderAgent.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/ai/orderAgent.ts) |
| **Edge / Middleware** | `src/proxy.ts` (NextAuth RBAC, tiered rate limit, CORS preflight, `private, no-store` headers on private routes) | [src/proxy.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/proxy.ts) |
| **Deployment** | Docker (`node:22-alpine` non-root `nextjs`), Railway (`railway.json`), Vercel (`vercel.json` `maxDuration: 15/30`), GitHub CodeQL | [Dockerfile](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/Dockerfile), [docker-compose.yml](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/docker-compose.yml), [vercel.json](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/vercel.json) |

---

## 3. Existing Database Schema Inventory (15 Models)

All models live in `src/models/` and share one MongoDB database:
1. **`User`** (`User.ts`) — Identity, credentials (`password`, `role`), password reset OTP fields, `pushToken`/`expoPushTokens[]`, and embedded `addresses[]`.
2. **`Customer`** (`Customer.ts`) — Legacy/denormalized customer aggregate (`email`, `ordersCount`, `totalSpent`, `lastOrderDate`), largely bypassed by `/api/admin/customers`.
3. **`Product`** (`Product.ts`) — Core catalog entity containing catalog attributes, `category` ref, embedded legacy `reviews[]`, `inventory`, `soldCount`, and embedded `variants[]` (each carrying `price`, `comparePrice`, `stock`, `combination[]`, `images[]`).
4. **`Category`** (`Category.ts`) — Product categories (`name`, `slug`, `isActive`).
5. **`VariationType`** & **`VariationValue`** (`VariationType.ts`, `VariationValue.ts`) — Global attribute taxonomy (`Color`, `Size`, `Pieces`, swatch hexes).
6. **`Order`** (`Order.ts`) — Customer/guest orders, line items, pricing totals, `paymentStatus`/`paymentMethod`, `stripePaymentIntentId`, `inventoryRestored`, `guestAccessToken`/`guestAccessTokenHash`, `courier`/`courierStatus`/`trackingTimeline[]`, `invoiceNumber`/`invoiceUrl`.
7. **`Counter`** (`Counter.ts`) — Atomic sequential counter (`invoice_YYYY`) for human-readable invoice numbers.
8. **`Coupon`** (`Coupon.ts`) — Promo codes (`code`, `discountType`, `discountValue`, `minOrderAmount`, `maxUses`, `usedCount`, `expiresAt`).
9. **`Review`** (`Review.ts`) — Standalone product reviews (`productId`, `userId`, `rating`, `comment`, `isVerifiedPurchase`, `status`).
10. **`Notification`** (`Notification.ts`) — In-app notification inbox per `user` and `order`.
11. **`Settings`** (`Settings.ts`) — Global singleton (`key: 'global'`) mixing `facebookPixel`, `shipping` rates/free-shipping rules, and `couriers[]` API secrets.
12. **`AiSettings`** (`AiSettings.ts`) — Global singleton (`key: 'global'`) storing encrypted AI keys (`gemini`, `openrouter`, `custom`) and chatbot/agent UX configuration.
13. **`AiOrderSession`** (`AiOrderSession.ts`) — Multi-turn conversational order agent state with 2-hour TTL (`expireAfterSeconds: 7200`).
14. **`BlogPost`** (`BlogPost.ts`) — Editorial blog posts with Markdown content.
15. **`MenuItem`** (`MenuItem.ts`) — Hierarchical header/navigation menu items.

---

## 4. Identified Technical Debt, Bottlenecks & Risks

### 4.1 Critical Correctness & Concurrency Issues
1. **Divergent & Vulnerable `/api/v1/orders` Endpoint**:
   - `POST /api/store/orders` delegates to the hardened `createStoreOrder()` in [src/lib/orderService.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/orderService.ts).
   - `POST /api/v1/orders` ([src/app/api/v1/orders/route.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/app/api/v1/orders/route.ts)) duplicates order creation logic **without** `calculateOrderPricing()` or conditional stock guards (`stock: { $gte: qty }`). It trusts `shippingCost` from the client, does not support coupons, uses unguarded `$inc` via `bulkWrite` (allowing negative inventory/overselling), and fails to generate `guestAccessTokenHash`.
2. **Stripe Currency & Pre-Order Payment Intent Gap**:
   - Storefront pricing and `Order.totalAmount` are in **BDT (`৳`)**, whereas [src/app/api/payment/create-intent/route.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/app/api/payment/create-intent/route.ts#L112-L114) passes `currency: 'usd'` and `amount: Math.round(targetTotalAmount * 100)`.
   - Calling `create-intent` *without* `orderId` creates a Stripe PaymentIntent before any `Order` exists in MongoDB. If a client pays and disconnects before calling `POST /api/store/orders`, `payment_intent.succeeded` in the webhook logs `"Order not found"` and returns `200`, leaving an orphaned charge with no order.
3. **Non-Atomic Multi-Item Reservation & Coupon Race Condition**:
   - `createStoreOrder()` updates `Product` documents sequentially in a loop with manual rollback (`Order` and `Product` are not wrapped in a MongoDB ACID transaction, nor is there a reservation expiry TTL for abandoned `card`/`bkash` pending orders).
   - `Coupon` increment (`{ $inc: { usedCount: 1 } }`) does not filter `{ $or: [{ maxUses: 0 }, { $expr: { $lt: ['$usedCount', '$maxUses'] } }] }`, allowing concurrent checkouts to exceed `maxUses`.
   - `PUT /api/admin/orders/[id]` and `DELETE /api/admin/orders/[id]` do not trigger `restoreOrderInventory()` when an order is cancelled or deleted.
4. **Unreliable In-Process Background Side Effects**:
   - `createStoreOrder()` runs `Promise.allSettled([generateInvoiceForOrder, sendOrderConfirmationEmail, sendTelegramNotification, appendOrderToSheet])` **unawaited**. In serverless (`vercel.json` `maxDuration: 15`) or container restarts, notifications, PDF invoices, and Google Sheets appends are silently dropped with no retry or Dead Letter Queue (DLQ).

### 4.2 Tight Coupling & Cross-Domain Queries
1. **Duplicate API Surfaces**: Products are exposed across `/api/products`, `/api/store/products`, `/api/v1/products`, and `/api/admin/products`; Orders across `/api/orders`, `/api/store/orders`, `/api/v1/orders`, and `/api/admin/orders`.
2. **Cross-Collection Joins & Implicit Coupling**:
   - `/api/admin/customers` executes a `$lookup` from `users` to `orders` on `customerEmail` (unbounded, no pagination).
   - Orders link to users via `customerEmail` instead of an immutable `userId` (breaking user history if email changes and violating DB-per-service ownership).
   - `Product` embeds `inventory`, `soldCount`, and `variants[].stock` directly inside the catalog document, coupling catalog reads/caching with high-write inventory mutations.
   - `Settings` singleton couples marketing (`facebookPixel`), checkout pricing (`shipping`), and fulfillment secrets (`couriers[]`).
   - `/api/orders/track` runs `.populate('items.product')` and falls back to `Order.find({}).sort({ createdAt: -1 }).limit(100)` full recent scan when an ID is short/unmatched.
3. **Client-Only Cart & Wishlist**:
   - `useCartStore` ([src/store/cartStore.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/store/cartStore.ts)) and `useWishlistStore` ([src/store/wishlistStore.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/store/wishlistStore.ts)) persist strictly to browser `localStorage`. There is no server-side cart/wishlist schema or API yet.

### 4.3 Security & Caching Gaps
1. **CORS Inconsistencies**: `/api/products`, `/api/notifications`, and `/api/mobile/push-token` still hardcode `Access-Control-Allow-Origin: *` instead of using the allowlist in [src/lib/cors.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/cors.ts).
2. **Account Enumeration on Forgot Password**: [src/app/api/auth/forgot-password/route.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/app/api/auth/forgot-password/route.ts#L41-L46) returns `404 No account found` despite its header comment stating account enumeration protection.
3. **Case-Sensitive Mobile Login Lookup**: [src/app/api/auth/mobile/login/route.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/app/api/auth/mobile/login/route.ts#L22) queries `{ email }` without `.toLowerCase().trim()`, unlike registration and web login.
4. **Dual Cache Layers & Non-Distributed L1**: `src/lib/cache.ts` maintains a process-local `Map` (`memoryCache`) alongside Upstash Redis, while `src/lib/cache/redis-cache.ts` hits Upstash Redis directly. In a multi-replica deployment, L1 memory caches drift out of sync across pods, and Upstash HTTP-only clients cannot speak native Redis TCP inside a Docker Compose stack without an adapter.
5. **Fallback Crypto Salt Risk**: [src/lib/ai/crypto.ts](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/src/lib/ai/crypto.ts) falls back to a static salt constant when `AI_SETTINGS_ENCRYPTION_KEY` / `NEXTAUTH_SECRET` are unset in dev; production services must enforce non-empty secret validation on startup.
6. **Minimal Test Coverage**: Only 13 unit tests exist ([tests/security.test.mjs](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/tests/security.test.mjs)) plus a k6 load test ([tests/load/k6-load-test.js](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/tests/load/k6-load-test.js)); `npm run lint` currently reports 31 errors and 28 warnings in legacy UI/AI files.

---

## 5. Audit Conclusion & Architectural Direction

The codebase has strong domain logic in `src/lib/` that maps cleanly into bounded microservices—**provided we do not over-fragment domains that do not exist yet**:
- **Do extract** genuine, active backend domains (`auth`, `user`, `catalog`, `inventory`, `order`, `payment`, `notification`, and `promotion` or `ai-assistant` where justified).
- **Do NOT create empty services**:
  - **Cart** currently has zero server persistence; rather than creating a hollow NestJS service immediately, implement optional Redis/Mongo cart persistence inside a lightweight service or BFF only when cross-device cart sync is introduced, or scaffold a focused Cart Service backed by Redis.
  - **Search** currently uses MongoDB `$text` indexes + Redis caching inside Catalog; keep Search as a dedicated read/query module inside **Catalog Service** (with clean `/search` contracts) until catalog volume justifies Elasticsearch/Meilisearch.
  - **CMS / Storefront Config (`BlogPost`, `MenuItem`, `FacebookPixel`)**: Keep served cleanly via Storefront/Catalog or a small Content module rather than inventing a bloated standalone microservice.
