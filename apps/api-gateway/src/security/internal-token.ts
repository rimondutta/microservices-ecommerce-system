import { createHmac, timingSafeEqual } from 'node:crypto';

export const INTERNAL_TIMESTAMP_HEADER = 'x-internal-timestamp';
export const INTERNAL_USER_ID_HEADER = 'x-authenticated-user-id';
export const INTERNAL_USER_EMAIL_HEADER = 'x-authenticated-user-email';
export const INTERNAL_USER_ROLE_HEADER = 'x-authenticated-user-role';

/**
 * Signs an internal service request so downstream microservices verify that
 * requests came through the trusted API Gateway (or authorized internal caller).
 */
export function signInternalServiceToken(params: {
  secret: string;
  method: string;
  path: string;
  correlationId: string;
  timestampMs?: number;
}): { token: string; timestamp: string } {
  const ts = String(params.timestampMs ?? Date.now());
  const canonical = `${ts}:${params.method.toUpperCase()}:${params.path}:${params.correlationId}`;
  const token = createHmac('sha256', params.secret).update(canonical).digest('hex');
  return { token, timestamp: ts };
}

/**
 * Verifies an internal service signature within a +/- 60s replay window.
 */
export function verifyInternalServiceToken(params: {
  secret: string;
  token: string | undefined;
  timestamp: string | undefined;
  method: string;
  path: string;
  correlationId: string;
  maxSkewMs?: number;
}): boolean {
  if (!params.token || !params.timestamp) return false;
  const parsedTs = Number(params.timestamp);
  if (!Number.isFinite(parsedTs)) return false;

  const skew = Math.abs(Date.now() - parsedTs);
  if (skew > (params.maxSkewMs ?? 60_000)) return false;

  const expected = signInternalServiceToken({
    secret: params.secret,
    method: params.method,
    path: params.path,
    correlationId: params.correlationId,
    timestampMs: parsedTs,
  }).token;

  const a = Buffer.from(params.token, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
