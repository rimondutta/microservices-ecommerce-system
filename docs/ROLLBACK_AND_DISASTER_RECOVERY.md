# Rollback, Backup & Disaster Recovery Runbook

---

## 1. Instant Per-Service Traffic Rollback (Strangler Fig)

Because original collections in the monolith database were never dropped and `api-gateway` routes dynamically per domain flag, any service regression can be rolled back in seconds without redeploying:

| Regressing Domain | Immediate Rollback Action (`api-gateway.env`) | Impact |
|---|---|---|
| Auth | Set `USE_AUTH_SERVICE=false` | Auth routes immediately fall back to Next.js monolith |
| User Profiles / Push | Set `USE_USER_SERVICE=false` | Profile, address, wishlist & customer endpoints fall back to monolith |
| Catalog / Blogs / Menu | Set `USE_CATALOG_SERVICE=false` | Product & category reads/writes route back to monolith |
| Order & Inventory | Set `USE_ORDER_SERVICE=false` & `USE_INVENTORY_SERVICE=false` | Checkout & admin order endpoints revert to monolith `orderService` |
| Stripe Payment | Set `USE_PAYMENT_SERVICE=false` | `/api/payment/*` routes revert to Next.js webhook/intent handlers |
| Coupons / Promotions | Set `USE_PROMOTION_SERVICE=false` | Coupon endpoints revert to `order-service` or monolith |
| Notifications | Set `USE_NOTIFICATION_SERVICE=false` | Notification API reverts to monolith |

Note: Any new orders or users created solely in isolated service DBs after cutover can be synced back or inspected cleanly since MongoDB ObjectIds (`_id`) match identically across schemas.

---

## 2. Database Backup & Restore

### Daily Automated `mongodump` Backup (Replica Set Safe)
```bash
DATE=$(date -u +%Y-%m-%dT%H-%M-%SZ)
for db in auth_db users_db catalog_db inventory_db orders_db payments_db promotions_db notifications_db; do
  mongodump --uri="mongodb://127.0.0.1:27017/${db}?replicaSet=rs0" \
    --oplog --gzip --archive="/backups/${db}-${DATE}.archive.gz"
done
```
*(In MongoDB Atlas production clusters, enable Continuous Cloud Backup / Point-in-Time Recovery across the cluster so all 8 logical databases share consistent snapshot windows.)*

### Single-Service Restore Procedure
```bash
mongorestore --uri="mongodb://127.0.0.1:27017/orders_db?replicaSet=rs0" \
  --nsInclude="orders_db.*" --drop --gzip --archive="/backups/orders_db-${DATE}.archive.gz"
```

---

## 3. Checkout Payment Saga & Inventory Recovery

### Scenario A: Stripe Webhook Missed During Network Outage
1. Customer charged by Stripe, but order remains `paymentStatus: 'pending'`.
2. Call Admin Reconcile via API Gateway:
   ```bash
   curl -X POST "https://your-gateway/api/admin/payment/reconcile/<orderId>" \
     -H "Authorization: Bearer <admin-jwt>"
   ```
3. `payment-service` retrieves authoritative `PaymentIntent` state from Stripe, verifies `expectedCents === amount_received`, transitions `PaymentTransaction` to `SUCCEEDED`, updates `order-service` to `paid`, and commits the stock hold.

### Scenario B: Abandoned Checkout Leaves Inventory Reserved
- `inventory-service` starts a 60-second background job in `ServiceMessagingWorker` executing `sweepExpiredReservations()`, restoring `availableQty` for reservations older than `RESERVATION_TTL_SECONDS` (`900s` default) and emitting `STOCK_RELEASED`.
- Admins can also trigger manually via `POST /api/inventory/internal/sweep-expired` (`AdminRoleGuard`).

---

## 4. RabbitMQ & Dead Letter Queue (DLQ) Handling

- Failed messages retry with exponential TTL backoff (`1s` -> `5s` -> `15s`) before routing to `.dlq` queues (`notification.events.dlq`, `order.payment.events.dlq`, `inventory.order.events.dlq`, `catalog.stock.events.dlq`, `user.order.events.dlq`).
- Inspect messages in RabbitMQ Management (`http://127.0.0.1:15672`) or move repaired messages back to the main exchange after resolving downstream errors. Because consumers record `{ eventId, consumerGroup }` in MongoDB `processed_events`, replaying messages is safe against duplicate side effects.

---

## 5. Redis Cache Failure Behavior

- `api-gateway` rate limiter and `catalog-service` `CatalogCacheService` are **fail-open** on Redis outages.
- `CatalogCacheService` opens its circuit breaker for `10s` on connection errors, immediately bypassing timeout waits and serving directly from MongoDB with single-flight coalescing while Prometheus fires `RedisCacheFallbackActive`.
