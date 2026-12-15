import test from 'node:test';
import assert from 'node:assert/strict';
import { BaseServiceEnvSchema, cleanEnv, validateEnv } from './index.js';

test('cleanEnv strips whitespace and wrapping quotes', () => {
  assert.equal(cleanEnv('  "my-secret"  '), 'my-secret');
  assert.equal(cleanEnv(" 'abc123' "), 'abc123');
  assert.equal(cleanEnv(undefined), '');
});

test('validateEnv returns typed defaults and rejects invalid values', () => {
  const valid = validateEnv(BaseServiceEnvSchema, {
    NODE_ENV: 'production',
    PORT: '4001',
    SERVICE_NAME: 'catalog-service',
  });
  assert.equal(valid.PORT, 4001);
  assert.equal(valid.SERVICE_NAME, 'catalog-service');

  assert.throws(
    () =>
      validateEnv(BaseServiceEnvSchema, {
        PORT: 'not-a-port',
      }),
    /Environment validation failed/
  );
});
