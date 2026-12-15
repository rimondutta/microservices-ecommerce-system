import { GatewayEnv } from '../config/gateway.env.js';

export type DownstreamTargetKey =
  | 'auth'
  | 'user'
  | 'catalog'
  | 'inventory'
  | 'order'
  | 'payment'
  | 'promotion'
  | 'notification'
  | 'monolith';

export type GatewayRateLimitTier = 'auth' | 'order' | 'ai' | 'upload' | 'global';

export interface RouteResolution {
  targetService: DownstreamTargetKey;
  targetBaseUrl: string;
  rateLimitTier: GatewayRateLimitTier;
  bypassRateLimit: boolean;
  requiresBearerAdmin: boolean;
}

const SENSITIVE_AUTH_PREFIXES = [
  '/api/auth/mobile/login',
  '/api/auth/mobile/google',
  '/api/auth/register',
  '/api/auth/forgot-password',
  '/api/auth/verify-reset-otp',
  '/api/auth/reset-password',
  '/api/auth/accept-invite',
];

export function resolveDownstreamRoute(
  pathname: string,
  env: GatewayEnv
): RouteResolution {
  let targetService: DownstreamTargetKey = 'monolith';
  let rateLimitTier: GatewayRateLimitTier = 'global';
  let bypassRateLimit = false;
  let requiresBearerAdmin = false;

  // Determine rate limit tier
  if (SENSITIVE_AUTH_PREFIXES.some((p) => pathname.startsWith(p))) {
    rateLimitTier = 'auth';
  } else if (pathname.startsWith('/api/auth/')) {
    bypassRateLimit = true;
  } else if (
    pathname.startsWith('/api/store/orders') ||
    pathname.startsWith('/api/v1/orders') ||
    pathname.startsWith('/api/payment/create-intent')
  ) {
    rateLimitTier = 'order';
  } else if (pathname.startsWith('/api/chat') || pathname.startsWith('/api/ai')) {
    rateLimitTier = 'ai';
  } else if (pathname.startsWith('/api/admin/upload')) {
    rateLimitTier = 'upload';
  }

  // Webhook calls carry cryptographic Stripe signatures — never drop them behind IP rate limits
  if (pathname.startsWith('/api/payment/webhook')) {
    bypassRateLimit = true;
  }

  // Admin API routes: Gateway enforces Bearer JWT RBAC if Authorization header is supplied;
  // cookie-based NextAuth admin sessions are forwarded to storefront BFF/monolith unless migrated.
  if (pathname.startsWith('/api/admin')) {
    requiresBearerAdmin = true;
  }

  // Strangler Fig routing table
  if (
    pathname.startsWith('/api/auth/mobile/login') ||
    pathname.startsWith('/api/auth/mobile/google') ||
    pathname.startsWith('/api/auth/register') ||
    pathname.startsWith('/api/auth/forgot-password') ||
    pathname.startsWith('/api/auth/verify-reset-otp') ||
    pathname.startsWith('/api/auth/reset-password') ||
    pathname.startsWith('/api/admin/invite')
  ) {
    if (env.USE_AUTH_SERVICE) targetService = 'auth';
  } else if (
    pathname.startsWith('/api/users/') ||
    pathname.startsWith('/api/auth/mobile/me') ||
    pathname.startsWith('/api/auth/mobile/update-profile') ||
    pathname.startsWith('/api/mobile/push-token') ||
    pathname.startsWith('/api/admin/customers') ||
    pathname.startsWith('/api/admin/users') ||
    pathname.startsWith('/api/admin/profile')
  ) {
    if (env.USE_USER_SERVICE) targetService = 'user';
  } else if (
    pathname.startsWith('/api/products') ||
    pathname.startsWith('/api/store/products') ||
    pathname.startsWith('/api/v1/products') ||
    pathname.startsWith('/api/categories') ||
    pathname.startsWith('/api/store/categories') ||
    pathname.startsWith('/api/v1/categories') ||
    pathname.startsWith('/api/blogs') ||
    pathname.startsWith('/api/menu') ||
    pathname.startsWith('/api/settings/pixel') ||
    pathname.startsWith('/api/admin/products') ||
    pathname.startsWith('/api/admin/categories') ||
    pathname.startsWith('/api/admin/variation-') ||
    pathname.startsWith('/api/admin/reviews') ||
    pathname.startsWith('/api/admin/blogs') ||
    pathname.startsWith('/api/admin/menu') ||
    pathname.startsWith('/api/admin/upload') ||
    pathname.startsWith('/api/admin/settings/pixel')
  ) {
    if (env.USE_CATALOG_SERVICE) targetService = 'catalog';
  } else if (pathname.startsWith('/api/inventory')) {
    if (env.USE_INVENTORY_SERVICE) targetService = 'inventory';
  } else if (
    pathname.startsWith('/api/orders') ||
    pathname.startsWith('/api/store/orders') ||
    pathname.startsWith('/api/v1/orders') ||
    pathname.startsWith('/api/admin/orders') ||
    pathname.startsWith('/api/settings/shipping') ||
    pathname.startsWith('/api/admin/settings/shipping') ||
    pathname.startsWith('/api/admin/settings/couriers')
  ) {
    if (env.USE_ORDER_SERVICE) targetService = 'order';
  } else if (
    pathname.startsWith('/api/payment/') ||
    pathname.startsWith('/api/admin/payment/')
  ) {
    if (env.USE_PAYMENT_SERVICE) targetService = 'payment';
  } else if (
    pathname.startsWith('/api/store/coupons') ||
    pathname.startsWith('/api/admin/coupons')
  ) {
    if (env.USE_PROMOTION_SERVICE) targetService = 'promotion';
    else if (env.USE_ORDER_SERVICE) targetService = 'order';
  } else if (pathname.startsWith('/api/notifications')) {
    if (env.USE_NOTIFICATION_SERVICE) targetService = 'notification';
  }

  const baseUrlMap: Record<DownstreamTargetKey, string> = {
    auth: env.AUTH_SERVICE_URL,
    user: env.USER_SERVICE_URL,
    catalog: env.CATALOG_SERVICE_URL,
    inventory: env.INVENTORY_SERVICE_URL,
    order: env.ORDER_SERVICE_URL,
    payment: env.PAYMENT_SERVICE_URL,
    promotion: env.PROMOTION_SERVICE_URL,
    notification: env.NOTIFICATION_SERVICE_URL,
    monolith: env.LEGACY_MONOLITH_URL,
  };

  return {
    targetService,
    targetBaseUrl: baseUrlMap[targetService],
    rateLimitTier,
    bypassRateLimit,
    requiresBearerAdmin,
  };
}
