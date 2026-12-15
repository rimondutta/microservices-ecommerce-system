import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { CORRELATION_ID_HEADER } from '@toyhourse/contracts';
import {
  TRACEPARENT_HEADER,
  generateCorrelationId,
  normalizeRouteForMetrics,
  parseOrCreateTraceparent,
  runWithTraceContext,
} from '@toyhourse/observability';
import type { ServiceMetricsRegistry } from '@toyhourse/observability';

export const SERVICE_METRICS_TOKEN = 'SERVICE_METRICS_TOKEN';

@Injectable()
export class CorrelationMetricsInterceptor implements NestInterceptor {
  constructor(
    @Inject(SERVICE_METRICS_TOKEN)
    private readonly metrics: ServiceMetricsRegistry
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const startMs = Date.now();
    const httpCtx = context.switchToHttp();
    const req = httpCtx.getRequest<{
      method: string;
      url?: string;
      headers: Record<string, string | string[] | undefined>;
    }>();
    const res = httpCtx.getResponse<{
      statusCode?: number;
      header?: (k: string, v: string) => void;
    }>();

    const rawHeader = req.headers[CORRELATION_ID_HEADER];
    const correlationId =
      (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim() ||
      generateCorrelationId();

    const rawTraceparent = req.headers[TRACEPARENT_HEADER];
    const trace = parseOrCreateTraceparent(
      Array.isArray(rawTraceparent) ? rawTraceparent[0] : rawTraceparent
    );

    if (typeof res?.header === 'function') {
      res.header(CORRELATION_ID_HEADER, correlationId);
      res.header(TRACEPARENT_HEADER, trace.traceparent);
    }

    const route = normalizeRouteForMetrics(req.url);

    return new Observable((subscriber) => {
      runWithTraceContext(
        {
          correlationId,
          traceparent: trace.traceparent,
          traceId: trace.traceId,
          spanId: trace.spanId,
        },
        () => {
          next
            .handle()
            .pipe(
              tap({
                next: () => {
                  this.metrics.incCounter('http_requests_total', {
                    method: req.method,
                    route,
                    status: res?.statusCode ?? 200,
                  });
                  this.metrics.observeDuration(
                    'http_request_duration_seconds',
                    Date.now() - startMs,
                    { method: req.method, route }
                  );
                },
                error: (err: unknown) => {
                  const status =
                    err instanceof HttpException ? err.getStatus() : 500;
                  this.metrics.incCounter('http_requests_total', {
                    method: req.method,
                    route,
                    status,
                  });
                  this.metrics.observeDuration(
                    'http_request_duration_seconds',
                    Date.now() - startMs,
                    { method: req.method, route }
                  );
                },
              })
            )
            .subscribe(subscriber);
        }
      );
    });
  }
}
