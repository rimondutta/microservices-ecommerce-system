import 'reflect-metadata';
import helmet from '@fastify/helmet';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createLogger } from '@toyhourse/logger';
import { AppModule } from './app.module.js';
import { loadPromotionEnv } from './config/promotion.env.js';

async function bootstrap(): Promise<void> {
  const env = loadPromotionEnv();
  const logger = createLogger({
    service: env.SERVICE_NAME,
    minLevel: env.LOG_LEVEL,
  });

  const adapter = new FastifyAdapter({
    trustProxy: true,
    bodyLimit: 256 * 1024,
  });

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: false,
    logger: false,
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  app.enableShutdownHooks();

  await app.listen(env.PORT, '0.0.0.0');
  logger.info('Promotion Service started', {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
  });
}

bootstrap().catch((err) => {
  console.error('[promotion-service] Fatal startup error:', err);
  process.exit(1);
});
