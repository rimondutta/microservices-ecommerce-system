import 'reflect-metadata';
import helmet from '@fastify/helmet';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { createLogger } from '@toyhourse/logger';
import { AppModule } from './app.module.js';
import { loadGatewayEnv } from './config/gateway.env.js';

async function bootstrap(): Promise<void> {
  const env = loadGatewayEnv();
  const logger = createLogger({
    service: env.SERVICE_NAME,
    minLevel: env.LOG_LEVEL,
  });

  const adapter = new FastifyAdapter({
    trustProxy: true,
    bodyLimit: 5 * 1024 * 1024, // 5MB max request payload (supports image upload endpoints)
  });

  // Preserve raw Buffer bytes on all incoming payloads so Stripe webhooks & multipart streams stay unaltered
  const fastifyInstance = adapter.getInstance();
  fastifyInstance.removeAllContentTypeParsers();
  fastifyInstance.addContentTypeParser(
    '*',
    { parseAs: 'buffer' },
    (_req, body, done) => {
      done(null, body);
    }
  );

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    { bufferLogs: false, logger: false }
  );

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });

  app.enableShutdownHooks();

  await app.listen(env.PORT, '0.0.0.0');
  logger.info('API Gateway started', {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
    legacyMonolithUrl: env.LEGACY_MONOLITH_URL,
  });
}

bootstrap().catch((err) => {
  console.error('[api-gateway] Fatal startup error:', err);
  process.exit(1);
});
