import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ServiceMetricsRegistry,
  buildHealthPayload,
  getCorrelationId,
  normalizeRouteForMetrics,
  parseOrCreateTraceparent,
  runWithTraceContext,
} from './index.js';

test('observability tracks correlationId, traceparent propagation, normalized routes, and Prometheus metrics', () => {
  const incomingTrace = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
  const child = parseOrCreateTraceparent(incomingTrace);
  assert.equal(child.traceId, '4bf92f3577b34da6a3ce929d0e0e4736');
  assert.equal(child.parentSpanId, '00f067aa0ba902b7');
  assert.notEqual(child.spanId, '00f067aa0ba902b7');

  assert.equal(
    normalizeRouteForMetrics('/api/admin/orders/507f1f77bcf86cd799439011?status=all'),
    '/api/admin/orders/:id'
  );

  const captured = runWithTraceContext(
    { correlationId: 'trace-abc', traceparent: child.traceparent },
    () => getCorrelationId()
  );
  assert.equal(captured, 'trace-abc');

  const health = buildHealthPayload('order-service', {
    mongo: { status: 'up', latencyMs: 4 },
    rabbitmq: { status: 'degraded', detail: 'reconnecting' },
  });
  assert.equal(health.status, 'degraded');

  const metrics = new ServiceMetricsRegistry('order-service');
  metrics.incCounter('http_requests_total', { method: 'POST', status: 200 });
  metrics.observeDuration('http_request_duration_seconds', 45, { route: '/orders' });
  const text = metrics.toPrometheusText();
  assert.match(text, /http_requests_total\{method="POST",service="order-service",status="200"\} 1/);
  assert.match(text, /http_request_duration_seconds_count\{route="\/orders",service="order-service"\} 1/);
  assert.match(text, /nodejs_heap_used_bytes\{service="order-service"\} \d+/);
});
