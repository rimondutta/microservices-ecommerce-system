# Environment Variable Configuration Guide

Every service validates its required environment variables fail-fast at startup using `@toyhourse/config` (`validateEnv`). Never commit real `.env` files or secrets to version control.

## Environment Templates (`infrastructure/env/`)

| Component | Template File | Critical Required Secrets |
| :--- | :--- | :--- |
| Storefront / Admin BFF | [infrastructure/env/storefront.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/storefront.env.example) | `NEXTAUTH_SECRET`, `MONGODB_URI`, `API_GATEWAY_URL` |
| Shared Local Infra | [infrastructure/env/infrastructure.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/infrastructure.env.example) | `REDIS_PASSWORD`, `RABBITMQ_PASSWORD`, `GRAFANA_ADMIN_PASSWORD` |
| API Gateway | [infrastructure/env/api-gateway.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/api-gateway.env.example) | `JWT_SECRET`, `INTERNAL_SERVICE_SECRET`, `REDIS_URL`, `MOBILE_ALLOWED_ORIGINS` |
| Auth Service | [infrastructure/env/auth-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/auth-service.env.example) | `MONGODB_URI` (`auth_db`), `JWT_SECRET`, `INTERNAL_SERVICE_SECRET` |
| User Service | [infrastructure/env/user-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/user-service.env.example) | `MONGODB_URI` (`users_db`), `JWT_SECRET`, `INTERNAL_SERVICE_SECRET` |
| Catalog Service | [infrastructure/env/catalog-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/catalog-service.env.example) | `MONGODB_URI` (`catalog_db`), `REDIS_URL`, `CLOUDINARY_*` |
| Inventory Service | [infrastructure/env/inventory-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/inventory-service.env.example) | `MONGODB_URI` (`inventory_db`), `RABBITMQ_URL`, `INTERNAL_SERVICE_SECRET` |
| Order Service | [infrastructure/env/order-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/order-service.env.example) | `MONGODB_URI` (`orders_db`), `RABBITMQ_URL`, `INTERNAL_SERVICE_SECRET` |
| Payment Service | [infrastructure/env/payment-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/payment-service.env.example) | `MONGODB_URI` (`payments_db`), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RABBITMQ_URL` |
| Promotion Service | [infrastructure/env/promotion-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/promotion-service.env.example) | `MONGODB_URI` (`promotions_db`), `RABBITMQ_URL`, `INTERNAL_SERVICE_SECRET` |
| Notification Service | [infrastructure/env/notification-service.env.example](file:///c:/Users/PC/Desktop/rimon-dutta/ecommerce-app-v1/infrastructure/env/notification-service.env.example) | `MONGODB_URI` (`notifications_db`), `RABBITMQ_URL`, `EMAIL_*`, `TELEGRAM_*` |

## Quick Local Initialization

Run the idempotent setup script to generate gitignored `infrastructure/env/*.env` files from your existing root `.env` (preserving any existing production/third-party credentials and generating strong local internal HMAC/JWT secrets only where missing):

```bash
node infrastructure/env/setup-env.mjs                # Localhost development mode
node infrastructure/env/setup-env.mjs --production   # Production Docker/service mode
node infrastructure/env/check-env.mjs                # Validate all 9 service Zod schemas
```

## Security Rules
1. Use strong random secrets (`openssl rand -hex 32`) for `JWT_SECRET`, `NEXTAUTH_SECRET`, and `INTERNAL_SERVICE_SECRET`.
2. In production MongoDB Atlas, create separate database users per logical database (`auth_db`, `users_db`, `catalog_db`, `inventory_db`, `orders_db`, `payments_db`, `promotions_db`, `notifications_db`) with `readWrite` restricted exclusively to that service's database.
3. Never expose `INTERNAL_SERVICE_SECRET`, `STRIPE_WEBHOOK_SECRET`, or RabbitMQ/Redis/Mongo ports to `0.0.0.0`.
