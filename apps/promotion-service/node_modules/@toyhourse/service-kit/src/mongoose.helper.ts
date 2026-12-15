import mongoose, { Connection } from 'mongoose';
import type { StructuredLogger } from '@toyhourse/logger';
import { sanitizeStringCredentials } from '@toyhourse/logger';
import type { DependencyHealth } from '@toyhourse/observability';

export interface MongoosePoolOptions {
  uri: string;
  maxPoolSize?: number;
  isProduction?: boolean;
  logger: StructuredLogger;
  serviceName: string;
}

export async function createServiceMongoConnection(
  opts: MongoosePoolOptions
): Promise<Connection> {
  const conn = mongoose.createConnection(opts.uri, {
    bufferCommands: false,
    autoIndex: !(opts.isProduction ?? false),
    maxPoolSize: opts.maxPoolSize ?? 10,
    minPoolSize: 0,
    maxIdleTimeMS: 60_000,
    waitQueueTimeoutMS: 10_000,
    serverSelectionTimeoutMS: 5_000,
    connectTimeoutMS: 5_000,
    socketTimeoutMS: 45_000,
  });

  conn.on('error', (err) => {
    opts.logger.error(`[${opts.serviceName}] MongoDB error`, {
      error: sanitizeStringCredentials(err instanceof Error ? err.message : String(err)),
    });
  });

  conn.on('disconnected', () => {
    opts.logger.warn(`[${opts.serviceName}] MongoDB disconnected`);
  });

  await conn.asPromise();
  opts.logger.info(`[${opts.serviceName}] MongoDB connected`, {
    maxPoolSize: opts.maxPoolSize ?? 10,
  });
  return conn;
}

export async function pingMongoConnection(
  conn: Connection | null | undefined
): Promise<DependencyHealth> {
  if (!conn || conn.readyState !== 1) {
    return { status: 'down', detail: 'MongoDB not connected' };
  }
  const start = Date.now();
  try {
    await conn.db?.admin().ping();
    return { status: 'up', latencyMs: Date.now() - start };
  } catch (err) {
    return {
      status: 'down',
      detail: err instanceof Error ? err.message : 'Ping failed',
    };
  }
}
