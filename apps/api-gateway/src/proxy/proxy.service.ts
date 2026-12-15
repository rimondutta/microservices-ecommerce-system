import { Inject, Injectable } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CORRELATION_ID_HEADER, INTERNAL_SERVICE_TOKEN_HEADER } from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import {
  generateCorrelationId,
  runWithTraceContext,
} from '@toyhourse/observability';
import type { ServiceMetricsRegistry } from '@toyhourse/observability';
import type { GatewayEnv } from '../config/gateway.env.js';
import { resolveDownstreamRoute } from '../routing/route-resolver.js';
import { JwtVerifierService, VerifiedJwtUser } from '../auth/jwt-verifier.service.js';
import { buildCorsHeaders } from '../security/cors.helper.js';
import {
  INTERNAL_TIMESTAMP_HEADER,
  INTERNAL_USER_EMAIL_HEADER,
  INTERNAL_USER_ID_HEADER,
  INTERNAL_USER_ROLE_HEADER,
  signInternalServiceToken,
} from '../security/internal-token.js';
import {
  GATEWAY_ENV,
  GATEWAY_LOGGER,
  RateLimiterService,
} from '../security/rate-limiter.service.js';

export const GATEWAY_METRICS = 'GATEWAY_METRICS';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

// Strip client-supplied internal trust headers to prevent spoofing
const STRIPPED_INBOUND_HEADERS = new Set([
  INTERNAL_SERVICE_TOKEN_HEADER,
  INTERNAL_TIMESTAMP_HEADER,
  INTERNAL_USER_ID_HEADER,
  INTERNAL_USER_EMAIL_HEADER,
  INTERNAL_USER_ROLE_HEADER,
]);

@Injectable()
export class ProxyService {
  constructor(
    @Inject(GATEWAY_ENV) private readonly env: GatewayEnv,
    @Inject(GATEWAY_LOGGER) private readonly logger: StructuredLogger,
    @Inject(GATEWAY_METRICS) private readonly metrics: ServiceMetricsRegistry,
    private readonly rateLimiter: RateLimiterService,
    private readonly jwtVerifier: JwtVerifierService
  ) {}

  async forwardRequest(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const startMs = Date.now();
    const rawUrl = req.raw.url || '/';
    const urlObj = new URL(rawUrl, 'http://localhost');
    const pathname = urlObj.pathname;
    const method = req.method.toUpperCase();
    const origin =
      typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

    const incomingCorrelation = req.headers[CORRELATION_ID_HEADER];
    const correlationId =
      typeof incomingCorrelation === 'string' && incomingCorrelation.trim()
        ? incomingCorrelation.trim()
        : generateCorrelationId();

    await runWithTraceContext({ correlationId }, async () => {
      const corsHeaders = buildCorsHeaders(origin, this.env);
      for (const [k, v] of Object.entries(corsHeaders)) {
        reply.header(k, v);
      }
      reply.header(CORRELATION_ID_HEADER, correlationId);

      // Preflight CORS
      if (method === 'OPTIONS') {
        reply.status(204).send();
        return;
      }

      const resolution = resolveDownstreamRoute(pathname, this.env);
      const clientIp = this.extractClientIp(req);

      // 1. Distributed Rate Limiting
      if (!resolution.bypassRateLimit) {
        const rl = await this.rateLimiter.check(clientIp, resolution.rateLimitTier);
        reply.header('X-RateLimit-Limit', String(rl.limit));
        reply.header('X-RateLimit-Remaining', String(rl.remaining));

        if (!rl.allowed) {
          reply.header('Retry-After', String(rl.retryAfterSeconds));
          this.metrics.incCounter('gateway_requests_total', {
            target: resolution.targetService,
            status: 429,
          });
          reply.status(429).send({
            success: false,
            error: `Too many requests. Please wait ${rl.retryAfterSeconds} seconds.`,
            retryAfter: rl.retryAfterSeconds,
            correlationId,
          });
          return;
        }
      }

      // 2. Bearer JWT Validation + Admin RBAC Enforcement
      const authHeader =
        typeof req.headers.authorization === 'string'
          ? req.headers.authorization
          : undefined;
      let verifiedUser: VerifiedJwtUser | null = null;
      if (authHeader) {
        verifiedUser = await this.jwtVerifier.verifyBearerToken(authHeader);
        if (!verifiedUser) {
          this.logger.security('Rejected invalid Bearer token at gateway', {
            pathname,
            ip: clientIp,
          });
          this.metrics.incCounter('gateway_requests_total', {
            target: resolution.targetService,
            status: 401,
          });
          reply.status(401).send({
            success: false,
            error: 'Invalid or expired authorization token',
            correlationId,
          });
          return;
        }
      }

      // If admin route is routed to an extracted microservice (not Next.js cookie BFF), require admin/manager JWT
      if (
        resolution.requiresBearerAdmin &&
        resolution.targetService !== 'monolith' &&
        (!verifiedUser || !['admin', 'manager'].includes(verifiedUser.role))
      ) {
        this.logger.security('Blocked unauthorized admin gateway request', {
          pathname,
          role: verifiedUser?.role ?? 'anonymous',
          ip: clientIp,
        });
        reply.status(verifiedUser ? 403 : 401).send({
          success: false,
          error: verifiedUser ? 'Forbidden' : 'Unauthorized',
          correlationId,
        });
        return;
      }

      // 3. Build signed internal proxy headers
      const outboundHeaders = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (HOP_BY_HOP_HEADERS.has(lower) || STRIPPED_INBOUND_HEADERS.has(lower)) {
          continue;
        }
        if (Array.isArray(value)) {
          outboundHeaders.set(key, value.join(', '));
        } else if (typeof value === 'string') {
          outboundHeaders.set(key, value);
        }
      }

      const internalSig = signInternalServiceToken({
        secret: this.env.INTERNAL_SERVICE_SECRET,
        method,
        path: pathname,
        correlationId,
      });

      outboundHeaders.set(CORRELATION_ID_HEADER, correlationId);
      outboundHeaders.set(INTERNAL_SERVICE_TOKEN_HEADER, internalSig.token);
      outboundHeaders.set(INTERNAL_TIMESTAMP_HEADER, internalSig.timestamp);

      if (verifiedUser) {
        outboundHeaders.set(INTERNAL_USER_ID_HEADER, verifiedUser.id);
        outboundHeaders.set(INTERNAL_USER_EMAIL_HEADER, verifiedUser.email);
        outboundHeaders.set(INTERNAL_USER_ROLE_HEADER, verifiedUser.role);
      }

      // Preserve raw buffer body intact (essential for Stripe webhooks and multipart uploads)
      let bodyPayload: Buffer | undefined;
      if (method !== 'GET' && method !== 'HEAD' && req.body !== undefined && req.body !== null) {
        if (Buffer.isBuffer(req.body)) {
          bodyPayload = req.body;
        } else if (typeof req.body === 'string') {
          bodyPayload = Buffer.from(req.body, 'utf8');
        } else {
          bodyPayload = Buffer.from(JSON.stringify(req.body), 'utf8');
        }
      }

      const targetUrl = `${resolution.targetBaseUrl}${urlObj.pathname}${urlObj.search}`;

      try {
        const upstreamRes = await fetch(targetUrl, {
          method,
          headers: outboundHeaders,
          body: bodyPayload ? new Uint8Array(bodyPayload) : undefined,
          redirect: 'manual',
          signal: AbortSignal.timeout(this.env.PROXY_TIMEOUT_MS),
        });

        upstreamRes.headers.forEach((value, key) => {
          const lower = key.toLowerCase();
          if (
            HOP_BY_HOP_HEADERS.has(lower) ||
            lower.startsWith('access-control-')
          ) {
            return;
          }
          reply.header(key, value);
        });

        const arrayBuf = await upstreamRes.arrayBuffer();
        const durationMs = Date.now() - startMs;

        this.metrics.incCounter('gateway_requests_total', {
          target: resolution.targetService,
          status: upstreamRes.status,
        });
        this.metrics.observeDuration('gateway_request_duration_seconds', durationMs, {
          target: resolution.targetService,
        });

        reply.status(upstreamRes.status).send(Buffer.from(arrayBuf));
      } catch (err) {
        const durationMs = Date.now() - startMs;
        this.metrics.incCounter('gateway_requests_total', {
          target: resolution.targetService,
          status: 502,
        });
        this.metrics.observeDuration('gateway_request_duration_seconds', durationMs, {
          target: resolution.targetService,
        });

        this.logger.error('Downstream service proxy failure', err, {
          targetService: resolution.targetService,
          pathname,
        });

        reply.status(502).send({
          success: false,
          error: 'Upstream service temporarily unavailable',
          correlationId,
        });
      }
    });
  }

  private extractClientIp(req: FastifyRequest): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0]!.trim();
    }
    return req.ip || '127.0.0.1';
  }
}
