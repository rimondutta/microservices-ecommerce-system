import { createHmac, randomUUID } from 'node:crypto';
import { cleanEnv } from '@/lib/env';

export interface InternalServiceIdentity {
  userId?: string;
  email?: string;
  role?: string;
}

/**
 * Signs an internal service-to-service HTTP request with the canonical HMAC format
 * verified by InternalGatewayGuard in @toyhourse/service-kit.
 */
export function buildInternalServiceHeaders(
  method: string,
  path: string,
  identity?: InternalServiceIdentity,
  correlationId: string = randomUUID()
): Record<string, string> {
  const headers: Record<string, string> = {
    'x-correlation-id': correlationId,
  };

  const secret = cleanEnv(process.env.INTERNAL_SERVICE_SECRET);
  if (secret) {
    const ts = String(Date.now());
    const pathname = path.split('?')[0] || '/';
    const canonical = `${ts}:${method.toUpperCase()}:${pathname}:${correlationId}`;
    headers['x-internal-service-token'] = createHmac('sha256', secret)
      .update(canonical)
      .digest('hex');
    headers['x-internal-timestamp'] = ts;
  }

  if (identity?.userId) headers['x-authenticated-user-id'] = identity.userId;
  if (identity?.email) headers['x-authenticated-user-email'] = identity.email;
  if (identity?.role) headers['x-authenticated-user-role'] = identity.role;

  return headers;
}
