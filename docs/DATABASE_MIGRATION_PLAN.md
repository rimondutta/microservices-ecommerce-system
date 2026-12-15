# Database Migration & Ownership Plan

**Principle**: Zero downtime, zero destructive data loss, and non-breaking transitions. Existing data in MongoDB Atlas is preserved and migrated through **copy-backfill -> dual-write/sync verification -> read-cutover -> privilege isolation**.

---

## 1. Current State vs. Target Logical Databases

Currently, all 15 Mongoose collections reside in a single MongoDB database referenced by `MONGODB_URI`.

In the target architecture, each service owns an isolated logical database (initially hosted in the same MongoDB Atlas cluster with **separate database users and least-privilege credentials per database**, and deployable to independent clusters anytime):

| Target Logical DB | Owning Service | Collections / Models | Source Collections in Monolith |
| :--- | :--- | :--- | :--- |
| **`auth_db`** | `auth-service` | `auth_users`, `refresh_tokens` | `users` (auth fields: `email`, `password`, `role`, `resetOtp*`) |
| **`users_db`** | `user-service` | `profiles`, `customer_metrics`, `wishlists` | `users` (`name`, `email`, `image`, `addresses`, `pushToken`, `expoPushTokens`), `customers`, aggregated `orders` stats |
| **`catalog_db`** | `catalog-service` | `products`, `categories`, `variation_types`, `variation_values`, `reviews`, `blog_posts`, `menu_items`, `store_config` | `products` (minus authoritative stock mutations), `categories`, `variationtypes`, `variationvalues`, `reviews`, `blogposts`, `menuitems`, `settings.facebookPixel` |
| **`inventory_db`** | `inventory-service` | `stock_items`, `stock_reservations`, `outbox_events` | `products` (`inventory`, `soldCount`, `variants._id`, `variants.sku`, `variants.stock`, `variants.isActive`) |
| **`orders_db`** | `order-service` | `orders`, `counters`, `shipping_settings`, `courier_configs`, `outbox_events`, `idempotency_keys` | `orders`, `counters`, `settings.shipping`, `settings.couriers` |
| **`payments_db`** | `payment-service` | `payment_transactions`, `webhook_event_logs`, `outbox_events` | `orders` (`stripePaymentIntentId`, `paymentMethod`, `paymentStatus`, `totalAmount`) |
| **`promotions_db`** | `promotion-service` | `coupons`, `coupon_redemptions` | `coupons` |
| **`notifications_db`** | `notification-service` | `notifications`, `notification_logs` | `notifications` |
| *(BFF / AI Module)* | Storefront AI BFF | `ai_settings`, `ai_order_sessions` | `aisettings`, `aiordersessions` (remains isolated until/unless AI extracts) |

---

## 2. Key Schema Fixes During Migration

1. **Attach Immutable `userId` to `Order` (`orders_db`)**:
   - Currently `Order` links to `User` by `customerEmail` string (`OrderSchema.index({ customerEmail: 1, createdAt: -1 })`).
   - Add `userId: { type: String, index: true }` to `Order` while keeping `customerEmail` for guest orders and backward compatibility.
   - Backfill script maps existing `orders.customerEmail` -> `users._id` (case-insensitive) without modifying guest orders.
2. **Decouple `inventory` & `soldCount` from `Product` (`catalog_db` -> `inventory_db`)**:
   - `inventory_db.stock_items` stores `{ productId, variantId, sku, availableQty, reservedQty, soldCount }`.
   - `catalog_db.products` retains a cached projection `inStock: boolean` / `stockSummary` updated asynchronously by `STOCK_RESERVED` / `STOCK_RELEASED` / `STOCK_COMMITTED` events so listing pages stay fast without synchronous joins.
3. **Separate `Settings` Singleton (`settings`)**:
   - `facebookPixel` -> `catalog_db.store_config`
   - `shipping` + `couriers` (with encrypted courier credentials) -> `orders_db`
4. **Normalize Legacy Embedded `Product.reviews[]`**:
   - Migrate any legacy items in `Product.reviews[]` into the standalone `catalog_db.reviews` collection with deduplication.
5. **Conditional Unique & Performance Indexes**:
   - `orders_db.orders`: `{ userId: 1, createdAt: -1 }`, `{ customerEmail: 1, createdAt: -1 }`, `{ invoiceNumber: 1 }` (`unique, sparse`), `{ guestAccessTokenHash: 1 }` (`sparse`), `{ fulfillmentStatus: 1, createdAt: -1 }`.
   - `inventory_db.stock_items`: `{ productId: 1, variantId: 1 }` (`unique`).
   - `inventory_db.stock_reservations`: `{ orderId: 1 }` (`unique`), `{ status: 1, expiresAt: 1 }` (for TTL reservation sweeper).
   - `payments_db.webhook_event_logs`: `{ stripeEventId: 1 }` (`unique`).
   - `payments_db.payment_transactions`: `{ orderId: 1 }`, `{ providerIntentId: 1 }` (`unique, sparse`), `{ idempotencyKey: 1 }` (`unique, sparse`).

---

## 3. Safe Non-Destructive Migration Workflow (Per Service)

For every database split (`auth_db`, `catalog_db`, `inventory_db`, `orders_db`, `payments_db`, `users_db`, `promotions_db`, `notifications_db`):

1. **Step A — Provision & Index**:
   - Create target logical database and scoped MongoDB Atlas user (`readWrite` on that DB only).
   - Run idempotent index creation script (`ensureIndexes()`).
2. **Step B — Idempotent Backfill Script (`upsert` only)**:
   - Run an idempotent Node/TS migration script reading from source collections in batches (`batchSize: 500`) and upserting by preserved `_id` (`ObjectId`) into the target DB.
   - Preserving original MongoDB `_id` values ensures zero breakage across existing URLs, invoices, mobile caches, and `localStorage` cart/wishlist IDs!
3. **Step C — Dual-Write / Shadow Verification Window**:
   - During cutover, run a verification script comparing document counts, checksums, and totals (`Order.totalAmount`, `Product.inventory` vs `stock_items.availableQty`, `User.email` counts) between source and target DBs.
4. **Step D — Cutover Reads & Writes**:
   - Switch service feature flag so all reads and writes route exclusively to the new service and its dedicated DB.
   - Keep legacy collections read-only for 14–30 days as a cold fallback snapshot before archiving.
5. **Step E — Credential Lockdown**:
   - Revoke cross-database permissions on the legacy shared MongoDB user; each service container receives only its own `*_MONGO_URI`.

---

## 4. Backup, Retention & Rollback

- **MongoDB Atlas Continuous Backups**: Verify automated point-in-time recovery (PITR) is active before any Step B backfill.
- **Pre-Migration Snapshot**: Take an explicit `mongodump` or Atlas on-demand snapshot before switching writes for `orders_db`, `inventory_db`, and `payments_db`.
- **Rollback**: Because original `_id`s are preserved and legacy collections are never dropped during migration, rolling back a phase only requires toggling the Gateway/BFF route flag back and running a delta sync of records created after cutover (`createdAt >= cutoverTimestamp`).
