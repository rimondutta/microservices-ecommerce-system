/**
 * Production Readiness Env Validator
 *
 * Validates all microservice env files via each service's Zod config loader
 * and checks root `.env` production requirements without exposing any secrets.
 *
 * Usage:
 *   node infrastructure/env/check-env.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dotenv = require('dotenv');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');

const SERVICES = [
  ['api-gateway', '../../apps/api-gateway/dist/config/gateway.env.js', 'loadGatewayEnv'],
  ['auth-service', '../../apps/auth-service/dist/config/auth.env.js', 'loadAuthEnv'],
  ['user-service', '../../apps/user-service/dist/config/user.env.js', 'loadUserEnv'],
  ['catalog-service', '../../apps/catalog-service/dist/config/catalog.env.js', 'loadCatalogEnv'],
  ['inventory-service', '../../apps/inventory-service/dist/config/inventory.env.js', 'loadInventoryEnv'],
  ['order-service', '../../apps/order-service/dist/config/order.env.js', 'loadOrderEnv'],
  ['payment-service', '../../apps/payment-service/dist/config/payment.env.js', 'loadPaymentEnv'],
  ['promotion-service', '../../apps/promotion-service/dist/config/promotion.env.js', 'loadPromotionEnv'],
  ['notification-service', '../../apps/notification-service/dist/config/notification.env.js', 'loadNotificationEnv'],
];

let hasErrors = false;
const warnings = [];

for (const [name, relMod, fnName] of SERVICES) {
  const envFile = path.join(__dirname, `${name}.env`);
  if (!fs.existsSync(envFile)) {
    console.error(`[FAIL] Missing ${envFile}`);
    hasErrors = true;
    continue;
  }
  const parsed = dotenv.parse(fs.readFileSync(envFile));
  const loader = require(path.join(__dirname, relMod))[fnName];
  try {
    const cfg = loader(parsed);
    console.log(
      `[OK]   ${name.padEnd(21)} NODE_ENV=${cfg.NODE_ENV} PORT=${cfg.PORT}`
    );
  } catch (err) {
    console.error(
      `[FAIL] ${name}: ${err instanceof Error ? err.message : String(err)}`
    );
    hasErrors = true;
  }
}

const rootEnvPath = path.join(ROOT_DIR, '.env');
if (!fs.existsSync(rootEnvPath)) {
  console.error('[FAIL] Missing root .env');
  hasErrors = true;
} else {
  const rootEnv = dotenv.parse(fs.readFileSync(rootEnvPath));
  if ((rootEnv.NEXTAUTH_SECRET || '').length < 32) {
    warnings.push('.env NEXTAUTH_SECRET should be at least 32 characters');
  }
  if (!/^https:\/\//i.test(rootEnv.NEXTAUTH_URL || '')) {
    warnings.push(
      '.env NEXTAUTH_URL is not HTTPS yet (update to https://your-domain.com before public production launch)'
    );
  }
  if (!rootEnv.STRIPE_SECRET_KEY || !rootEnv.STRIPE_WEBHOOK_SECRET) {
    warnings.push(
      'STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET not set (required only if card checkout via Stripe is enabled)'
    );
  }
  if ((rootEnv.MONGODB_URI || '').includes('localhost')) {
    warnings.push(
      '.env MONGODB_URI targets localhost (replace with MongoDB Atlas / managed replica set URI for cloud deployment)'
    );
  }
}

if (warnings.length > 0) {
  console.log('\n[ACTION ITEMS FOR CLOUD / LIVE PRODUCTION]');
  for (const w of warnings) {
    console.log(`  - ${w}`);
  }
}

if (hasErrors) {
  process.exit(1);
}
console.log('\n[PASS] All 9 microservice schemas validated successfully.');
