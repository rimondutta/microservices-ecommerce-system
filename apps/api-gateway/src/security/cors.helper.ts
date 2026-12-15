import { GatewayEnv } from '../config/gateway.env.js';

export function parseAllowedOrigins(env: GatewayEnv): string[] {
  return env.MOBILE_ALLOWED_ORIGINS.split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function isOriginAllowed(origin: string | undefined, env: GatewayEnv): boolean {
  if (!origin) return true;
  if (env.NODE_ENV === 'development') {
    if (
      origin.startsWith('http://localhost:') ||
      origin.startsWith('http://127.0.0.1:') ||
      origin === 'http://localhost' ||
      origin === 'http://127.0.0.1'
    ) {
      return true;
    }
  }
  return parseAllowedOrigins(env).includes(origin);
}

export function buildCorsHeaders(
  origin: string | undefined,
  env: GatewayEnv
): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, Idempotency-Key, X-Requested-With, X-Correlation-Id',
    'Access-Control-Max-Age': '86400',
  };

  if (origin && isOriginAllowed(origin, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  } else if (!origin && env.NODE_ENV === 'development') {
    headers['Access-Control-Allow-Origin'] = '*';
  }

  return headers;
}
