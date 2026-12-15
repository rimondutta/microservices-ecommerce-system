import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, sanitizeStringCredentials } from './index.js';

test('StructuredLogger redacts secrets, tokens, and URIs', () => {
  const lines: string[] = [];
  const logger = createLogger({
    service: 'payment-service',
    sink: (line) => lines.push(line),
    getCorrelationId: () => 'corr-xyz',
  });

  logger.info('Processing payment', {
    orderId: 'order-1',
    apiKey: 'sk_live_secret_123',
    stripeWebhookSecret: 'whsec_999',
    nested: { authorization: 'Bearer abcdef.ghijkl.mnopqr' },
  });

  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]!);
  assert.equal(parsed.correlationId, 'corr-xyz');
  assert.equal(parsed.meta.orderId, 'order-1');
  assert.equal(parsed.meta.apiKey, '[REDACTED]');
  assert.equal(parsed.meta.stripeWebhookSecret, '[REDACTED]');
  assert.equal(parsed.meta.nested.authorization, '[REDACTED]');

  const scrubbed = sanitizeStringCredentials(
    'Failed connecting to mongodb+srv://admin:SuperSecretPass@cluster0.mongodb.net/eco'
  );
  assert.equal(scrubbed.includes('SuperSecretPass'), false);
  assert.equal(scrubbed.includes('[REDACTED]@cluster0'), true);
});
