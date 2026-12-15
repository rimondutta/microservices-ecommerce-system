export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'security';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  security: 50,
};

const SENSITIVE_KEY_PATTERNS: RegExp[] = [
  /passw(or)?d/i,
  /secret/i,
  /token/i,
  /auth(orization)?/i,
  /api[-_]?key/i,
  /cookie/i,
  /credit[-_]?card/i,
  /cvv/i,
  /private[-_]?key/i,
  /mongo(db)?[-_]?uri/i,
  /stripe/i,
];

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

export function sanitizeStringCredentials(text: string): string {
  return text
    .replace(/(mongodb(?:\+srv)?:\/\/)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/(amqps?:\/\/)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/(rediss?:\/\/)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]');
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return sanitizeStringCredentials(value);
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeStringCredentials(value.message),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }

  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      output[key] = isSensitiveKey(key) ? '[REDACTED]' : redactValue(val, depth + 1);
    }
    return output;
  }

  return value;
}

export interface LoggerOptions {
  service: string;
  minLevel?: Exclude<LogLevel, 'security'>;
  getCorrelationId?: () => string | undefined;
  sink?: (line: string, level: LogLevel) => void;
}

export class StructuredLogger {
  private readonly service: string;
  private readonly minPriority: number;
  private readonly getCorrelationId?: () => string | undefined;
  private readonly sink: (line: string, level: LogLevel) => void;

  constructor(options: LoggerOptions) {
    this.service = options.service;
    this.minPriority = LEVEL_PRIORITY[options.minLevel ?? 'info'];
    this.getCorrelationId = options.getCorrelationId;
    this.sink =
      options.sink ??
      ((line, level) => {
        if (level === 'error' || level === 'security') {
          process.stderr.write(`${line}\n`);
        } else {
          process.stdout.write(`${line}\n`);
        }
      });
  }

  private emit(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY[level] < this.minPriority && level !== 'security') {
      return;
    }

    const correlationId =
      (meta?.correlationId as string | undefined) ?? this.getCorrelationId?.();

    const record: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      service: this.service,
      message: sanitizeStringCredentials(message),
    };

    if (correlationId) {
      record.correlationId = correlationId;
    }

    if (meta && Object.keys(meta).length > 0) {
      record.meta = redactValue(meta);
    }

    this.sink(JSON.stringify(record), level);
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.emit('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.emit('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.emit('warn', message, meta);
  }

  error(message: string, error?: unknown, meta?: Record<string, unknown>): void {
    this.emit('error', message, {
      ...meta,
      ...(error !== undefined ? { error: redactValue(error) } : {}),
    });
  }

  security(message: string, meta?: Record<string, unknown>): void {
    this.emit('security', message, meta);
  }
}

export function createLogger(options: LoggerOptions): StructuredLogger {
  return new StructuredLogger(options);
}
