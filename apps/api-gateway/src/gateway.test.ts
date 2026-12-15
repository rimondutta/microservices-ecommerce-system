import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { SignJWT } from 'jose';
import { AppModule } from './app.module.js';
import { loadGatewayEnv } from './config/gateway.env.js';
import { resolveDownstreamRoute } from './routing/route-resolver.js';
import {
  signInternalServiceToken,
  verifyInternalServiceToken,
} from './security/internal-token.js';
import { buildCorsHeaders, isOriginAllowed } from './security/cors.helper.js';
import { JwtVerifierService } from './auth/jwt-verifier.service.js';

const baseEnv = loadGatewayEnv({
  NODE_ENV: 'production',
  PORT: '4000',
  JWT_SECRET: 'test-jwt-secret-that-is-over-32-chars-long',
  INTERNAL_SERVICE_SECRET: 'test-internal-hmac-secret-over-32-chars',
  MOBILE_ALLOWED_ORIGINS: 'https://toyhourse.com,https://app.toyhourse.com',
});

test('Strangler Fig router defaults to monolith and shifts cleanly when flags enabled', () => {
  const defaultOrders = resolveDownstreamRoute('/api/store/orders', baseEnv);
  assert.equal(defaultOrders.targetService, 'monolith');
  assert.equal(defaultOrders.rateLimitTier, 'order');

  const extractedEnv = loadGatewayEnv({
    NODE_ENV: 'production',
    JWT_SECRET: 'test-jwt-secret-that-is-over-32-chars-long',
    INTERNAL_SERVICE_SECRET: 'test-internal-hmac-secret-over-32-chars',
    USE_CATALOG_SERVICE: 'true',
    USE_ORDER_SERVICE: 'true',
  });

  const catalogRoute = resolveDownstreamRoute('/api/v1/products', extractedEnv);
  assert.equal(catalogRoute.targetService, 'catalog');
  assert.equal(catalogRoute.targetBaseUrl, 'http://localhost:4003');

  const webhookRoute = resolveDownstreamRoute('/api/payment/webhook', extractedEnv);
  assert.equal(webhookRoute.bypassRateLimit, true);
});

test('Internal service HMAC token signs and verifies within replay window', () => {
  const now = Date.now();
  const signed = signInternalServiceToken({
    secret: baseEnv.INTERNAL_SERVICE_SECRET,
    method: 'POST',
    path: '/api/store/orders',
    correlationId: 'corr-123',
    timestampMs: now,
  });

  assert.equal(
    verifyInternalServiceToken({
      secret: baseEnv.INTERNAL_SERVICE_SECRET,
      token: signed.token,
      timestamp: signed.timestamp,
      method: 'POST',
      path: '/api/store/orders',
      correlationId: 'corr-123',
    }),
    true
  );

  // Tampered path must fail verification
  assert.equal(
    verifyInternalServiceToken({
      secret: baseEnv.INTERNAL_SERVICE_SECRET,
      token: signed.token,
      timestamp: signed.timestamp,
      method: 'POST',
      path: '/api/admin/orders',
      correlationId: 'corr-123',
    }),
    false
  );

  // Expired token (> 60s old) must fail verification
  assert.equal(
    verifyInternalServiceToken({
      secret: baseEnv.INTERNAL_SERVICE_SECRET,
      token: signed.token,
      timestamp: String(now - 120_000),
      method: 'POST',
      path: '/api/store/orders',
      correlationId: 'corr-123',
    }),
    false
  );
});

test('CORS helper enforces allowlist in production', () => {
  assert.equal(isOriginAllowed('https://toyhourse.com', baseEnv), true);
  assert.equal(isOriginAllowed('https://evil.com', baseEnv), false);
  const headers = buildCorsHeaders('https://evil.com', baseEnv);
  assert.equal(headers['Access-Control-Allow-Origin'], undefined);
});

test('JwtVerifierService validates valid Bearer token and rejects tampered ones', async () => {
  const verifier = new JwtVerifierService(baseEnv);
  const secretBytes = new TextEncoder().encode(baseEnv.JWT_SECRET);

  const token = await new SignJWT({
    id: '507f1f77bcf86cd799439011',
    email: 'buyer@toyhourse.com',
    role: 'customer',
    name: 'Buyer',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('1h')
    .sign(secretBytes);

  const verified = await verifier.verifyBearerToken(`Bearer ${token}`);
  assert.deepEqual(verified, {
    id: '507f1f77bcf86cd799439011',
    email: 'buyer@toyhourse.com',
    role: 'customer',
    name: 'Buyer',
  });

  const invalid = await verifier.verifyBearerToken(`Bearer ${token}tampered`);
  assert.equal(invalid, null);
});

test('API Gateway boots with Fastify, proxies requests, strips spoofed headers, and signs internal HMAC', async () => {
  let receivedHeaders: http.IncomingHttpHeaders = {};
  let receivedBody = '';

  const upstream = http.createServer((req, res) => {
    receivedHeaders = req.headers;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      receivedBody = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, upstreamPath: req.url }));
    });
  });

  const prevEnv = { ...process.env };
  let app: NestFastifyApplication | undefined;

  try {
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamAddr = upstream.address() as { port: number };

    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = baseEnv.JWT_SECRET;
    process.env.INTERNAL_SERVICE_SECRET = baseEnv.INTERNAL_SERVICE_SECRET;
    process.env.LEGACY_MONOLITH_URL = `http://127.0.0.1:${upstreamAddr.port}`;
    delete process.env.REDIS_URL;

    const adapter = new FastifyAdapter();
    const fastify = adapter.getInstance();
    fastify.removeAllContentTypeParsers();
    fastify.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => {
      done(null, body);
    });

    app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const healthRes = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(healthRes.statusCode, 200);
    const healthBody = JSON.parse(healthRes.payload);
    assert.equal(healthBody.service, 'api-gateway');

    const metricsRes = await app.inject({ method: 'GET', url: '/metrics' });
    assert.equal(metricsRes.statusCode, 200);
    assert.match(metricsRes.payload, /process_uptime_seconds\{service="api-gateway"\}/);

    // Unauthenticated invalid Bearer token must be rejected before touching upstream
    const badAuthRes = await app.inject({
      method: 'GET',
      url: '/api/orders',
      headers: { authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(badAuthRes.statusCode, 401);

    // Spoofed internal header must be stripped and replaced with gateway's genuine signature
    const rawPayload = '{"items":[{"productId":"507f1f77bcf86cd799439011","quantity":1}]}';
    const proxyRes = await app.inject({
      method: 'POST',
      url: '/api/store/orders',
      headers: {
        'content-type': 'application/json',
        'x-authenticated-user-id': 'spoofed-admin',
        'x-correlation-id': 'test-corr-999',
      },
      payload: rawPayload,
    });

    assert.equal(proxyRes.statusCode, 200);
    assert.equal(receivedBody, rawPayload);
    assert.equal(receivedHeaders['x-authenticated-user-id'], undefined);
    assert.equal(receivedHeaders['x-correlation-id'], 'test-corr-999');

    const validInternal = verifyInternalServiceToken({
      secret: baseEnv.INTERNAL_SERVICE_SECRET,
      token: String(receivedHeaders['x-internal-service-token'] || ''),
      timestamp: String(receivedHeaders['x-internal-timestamp'] || ''),
      method: 'POST',
      path: '/api/store/orders',
      correlationId: 'test-corr-999',
    });
    assert.equal(validInternal, true);
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
    upstream.closeAllConnections?.();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    process.env = prevEnv;
  }
});
