import { randomUUID } from 'node:crypto';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { registerAuth } from './lib/auth.js';
import { registerDocs } from './lib/docs.js';
import { registerErrorHandler } from './lib/error-handler.js';
import { loggerOptions } from './lib/logger.js';
import type { ApiMetrics } from './lib/metrics.js';
import { alertRoutes } from './modules/alerts/routes.js';
import type { TelegramClient } from './modules/alerts/telegram.js';
import { authRoutes } from './modules/auth/routes.js';
import { createAuthService } from './modules/auth/service.js';
import type { ChecksQueue } from './modules/checks/queue.js';
import { systemResolver, type Resolver } from './modules/checks/ssrf-guard.js';
import { monitorRoutes } from './modules/monitors/routes.js';
import { createMonitorsService } from './modules/monitors/service.js';
import { createStatsService } from './modules/stats/service.js';
import { publicStatusRoutes, statusPageRoutes } from './modules/status-pages/routes.js';
import { createStatusPagesService } from './modules/status-pages/service.js';
import { healthRoutes, type ReadinessCheck } from './routes/health.js';

export interface AppDeps {
  db: Db;
  redis: Redis;
  checksQueue: ChecksQueue;
  /** null when TELEGRAM_BOT_TOKEN is not set. */
  telegram?: TelegramClient | null;
  readinessChecks?: ReadinessCheck[];
  metrics?: ApiMetrics;
  /** DNS resolver for the SSRF guard; tests pass a fake one. */
  resolve?: Resolver;
}

const MAX_MONITORS_PER_USER = 20;

/**
 * Builds the Fastify instance without starting it.
 * Dependencies are passed in, so tests can give it their own database and Redis
 * and call app.inject() instead of opening a real port.
 */
export async function buildApp(config: Config, deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: loggerOptions(config),
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);

  if (deps.metrics) {
    const { httpDuration } = deps.metrics;
    app.addHook('onResponse', async (request, reply) => {
      httpDuration.observe(
        {
          method: request.method,
          // The route pattern (/monitors/:id), never the raw URL: ids would explode cardinality.
          route: request.routeOptions.url ?? 'unmatched',
          status_code: String(reply.statusCode),
        },
        reply.elapsedTime / 1000,
      );
    });
  }

  // Return the request id so a client can quote it when reporting a problem.
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // Counters live in Redis, so the limit holds across several API replicas.
  await app.register(rateLimit, {
    global: true,
    max: 100,
    timeWindow: '1 minute',
    redis: deps.redis,
    nameSpace: 'pingwatch:ratelimit:',
  });

  await registerDocs(app);
  await registerAuth(app, config.JWT_SECRET);

  await app.register(healthRoutes, { checks: deps.readinessChecks ?? [] });

  const authService = createAuthService(deps.db, {
    refreshTokenTtlDays: config.REFRESH_TOKEN_TTL_DAYS,
  });
  await app.register(authRoutes, {
    prefix: '/api/v1',
    authService,
    accessTokenTtl: config.ACCESS_TOKEN_TTL,
  });

  const monitorsService = createMonitorsService(deps.db, {
    resolve: deps.resolve ?? systemResolver,
    allowPrivate: config.ALLOW_PRIVATE_TARGETS,
    maxPerUser: MAX_MONITORS_PER_USER,
    checksQueue: deps.checksQueue,
  });
  await app.register(monitorRoutes, {
    prefix: '/api/v1',
    monitorsService,
    statsService: createStatsService(deps.db),
  });
  const statusPagesService = createStatusPagesService(deps.db, deps.redis);
  await app.register(statusPageRoutes, { prefix: '/api/v1', statusPagesService });
  await app.register(publicStatusRoutes, { statusPagesService });

  await app.register(alertRoutes, {
    prefix: '/api/v1',
    db: deps.db,
    telegram: deps.telegram ?? null,
  });

  return app;
}
