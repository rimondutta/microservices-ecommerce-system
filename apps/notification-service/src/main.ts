import 'reflect-metadata';
import helmet from '@fastify/helmet';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createLogger } from '@toyhourse/logger';
import { AppModule } from './app.module.js';
import { loadNotificationEnv } from './config/notification.env.js';

async function bootstrap(): Promise<void> {
  const env = loadNotificationEnv();
  const logger = createLogger({
    service: env.SERVICE_NAME,
    minLevel: env.LOG_LEVEL,
  });

  const adapter = new FastifyAdapter({
    trustProxy: true,
    bodyLimit: 512 * 1024,
  });

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: false,
    logger: false,
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  app.enableShutdownHooks();

  await app.listen(env.PORT, '0.0.0.0');
  logger.info('Notification Service started', {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
  });
}

bootstrap().catch((err) => {
  console.error('[notification-service] Fatal startup error:', err);
  process.exit(1);
});
