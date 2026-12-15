import test from 'node:test';
import assert from 'node:assert/strict';
import { signInternalServiceToken, verifyInternalServiceToken } from './internal-auth.js';

test('service-kit signs and verifies internal service tokens cleanly', () => {
  const secret = 'shared-internal-secret-at-least-32-chars';
  const signed = signInternalServiceToken({
    secret,
    method: 'GET',
    path: '/api/products',
    correlationId: 'corr-42',
  });

  assert.equal(
    verifyInternalServiceToken({
      secret,
      token: signed.token,
      timestamp: signed.timestamp,
      method: 'GET',
      path: '/api/products',
      correlationId: 'corr-42',
    }),
    true
  );
});
