import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { CORRELATION_ID_HEADER, INTERNAL_SERVICE_TOKEN_HEADER } from '@toyhourse/contracts';

export const INTERNAL_TIMESTAMP_HEADER = 'x-internal-timestamp';
export const INTERNAL_USER_ID_HEADER = 'x-authenticated-user-id';
export const INTERNAL_USER_EMAIL_HEADER = 'x-authenticated-user-email';
export const INTERNAL_USER_ROLE_HEADER = 'x-authenticated-user-role';

export const SERVICE_AUTH_CONFIG = 'SERVICE_AUTH_CONFIG';

export interface ServiceAuthConfig {
  internalServiceSecret: string;
  requireGatewaySignature?: boolean;
}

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

@Injectable()
export class InternalGatewayGuard implements CanActivate {
  constructor(
    @Inject(SERVICE_AUTH_CONFIG) private readonly config: ServiceAuthConfig
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      method: string;
      raw?: { url?: string };
      url?: string;
      headers: Record<string, string | string[] | undefined>;
    }>();

    const token = headerVal(req.headers[INTERNAL_SERVICE_TOKEN_HEADER]);
    const timestamp = headerVal(req.headers[INTERNAL_TIMESTAMP_HEADER]);
    const correlationId = headerVal(req.headers[CORRELATION_ID_HEADER]) ?? '';

    if (!token && !this.config.requireGatewaySignature) {
      return true;
    }

    const rawUrl = req.raw?.url ?? req.url ?? '/';
    const pathname = new URL(rawUrl, 'http://localhost').pathname;

    const valid = verifyInternalServiceToken({
      secret: this.config.internalServiceSecret,
      token,
      timestamp,
      method: req.method,
      path: pathname,
      correlationId,
    });

    if (!valid) {
      throw new UnauthorizedException('Invalid or missing internal service signature');
    }

    return true;
  }
}

@Injectable()
export class AdminRoleGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
    }>();
    const role = headerVal(req.headers[INTERNAL_USER_ROLE_HEADER]);
    if (!role) {
      throw new UnauthorizedException('Authentication required');
    }
    if (role !== 'admin' && role !== 'manager') {
      throw new ForbiddenException('Admin or manager privileges required');
    }
    return true;
  }
}

export function headerVal(val: string | string[] | undefined): string | undefined {
  if (Array.isArray(val)) return val[0];
  return val;
}
