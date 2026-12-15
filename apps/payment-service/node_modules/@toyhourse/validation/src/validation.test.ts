import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeExternalUrl,
  escapeRegex,
  isPrivateOrReservedIp,
  isSafePublicHttpUrl,
  isValidObjectId,
  normalizeAndValidateEmail,
  roundMoney,
  sanitizeCustomHeaders,
  validateIdempotencyKey,
} from './index.js';

test('validation helpers sanitize inputs and prevent SSRF/ReDoS', async () => {
  assert.equal(normalizeAndValidateEmail(' User@Example.COM '), 'user@example.com');
  assert.equal(normalizeAndValidateEmail('bad email@x.com'), null);
  assert.equal(escapeRegex('car (red)+?'), 'car \\(red\\)\\+\\?');
  assert.equal(isValidObjectId('507f1f77bcf86cd799439011'), true);
  assert.equal(isValidObjectId('12345'), false);
  assert.equal(roundMoney(100.1 + 200.2), 300.3);

  // IPv4, IPv6, metadata & Docker hostname SSRF protections
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('172.17.0.2'), true);
  assert.equal(isPrivateOrReservedIp('100.64.0.1'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  assert.equal(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isSafePublicHttpUrl('http://inventory-service:4004/api/inventory'), false);
  assert.equal(isSafePublicHttpUrl('http://[::ffff:127.0.0.1]/admin'), false);
  assert.equal(isSafePublicHttpUrl('http://example.com', { requireHttps: true }), false);
  assert.equal(isSafePublicHttpUrl('https://res.cloudinary.com/demo/image.png', { requireHttps: true }), true);

  // DNS resolution & rebinding guard
  await assert.rejects(
    () =>
      assertSafeExternalUrl('https://rebind.attacker.example/v1', {
        requireHttps: true,
        lookupFn: async () => [{ address: '127.0.0.1' }],
      }),
    /private or reserved IP/
  );
  const okUrl = await assertSafeExternalUrl('https://api.openai.com/v1', {
    requireHttps: true,
    lookupFn: async () => [{ address: '104.18.7.192' }],
  });
  assert.equal(okUrl.hostname, 'api.openai.com');

  // Custom header allowlist & CRLF rejection
  assert.throws(
    () => sanitizeCustomHeaders({ Host: 'internal', 'X-Title': 'ok' }),
    /not permitted/
  );
  assert.throws(
    () => sanitizeCustomHeaders({ Authorization: 'Bearer evil' }),
    /not permitted/
  );
  assert.throws(
    () => sanitizeCustomHeaders({ 'x-internal-service-token': 'forged' }),
    /not permitted/
  );
  assert.throws(
    () => sanitizeCustomHeaders({ 'X-Title': 'bad\r\nX-Injected: 1' }),
    /Invalid value/
  );
  assert.deepEqual(
    sanitizeCustomHeaders({ 'X-Title': 'Toy Hourse', 'HTTP-Referer': 'https://toyhourse.com' }),
    { 'X-Title': 'Toy Hourse', 'HTTP-Referer': 'https://toyhourse.com' }
  );

  assert.equal(validateIdempotencyKey('checkout-12345678'), 'checkout-12345678');
  assert.equal(validateIdempotencyKey('short'), null);
});
