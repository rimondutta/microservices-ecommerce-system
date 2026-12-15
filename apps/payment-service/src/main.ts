import 'reflect-metadata';
import helmet from '@fastify/helmet';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyRequest } from 'fastify';
import { createLogger } from '@toyhourse/logger';
import { AppModule } from './app.module.js';
import { loadPaymentEnv } from './config/payment.env.js';

async function bootstrap(): Promise<void> {
  const env = loadPaymentEnv();
  const logger = createLogger({
    service: env.SERVICE_NAME,
    minLevel: env.LOG_LEVEL,
  });

  const adapter = new FastifyAdapter({
    trustProxy: true,
    bodyLimit: 1024 * 1024,
  });

  // Preserve exact unaltered Buffer bytes for Stripe webhook HMAC verification
  const fastifyInstance = adapter.getInstance();
  fastifyInstance.removeContentTypeParser('application/json');
  fastifyInstance.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req, body: Buffer, done) => {
      (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body;
      if (body.length === 0) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(body.toString('utf8')));
      } catch (err) {
        done(err as Error, undefined);
      }
    }
  );

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: false,
    logger: false,
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  app.enableShutdownHooks();

  await app.listen(env.PORT, '0.0.0.0');
  logger.info('Payment Service started', { port: env.PORT, nodeEnv: env.NODE_ENV });
}

bootstrap().catch((err) => {
  console.error('[payment-service] Fatal startup error:', err);
  process.exit(1);
});
