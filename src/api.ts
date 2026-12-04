import { sql } from 'drizzle-orm';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { createApiMetrics, createRegistry, startMetricsServer } from './lib/metrics.js';
import { createRedis } from './lib/redis.js';
import { createTelegramClient } from './modules/alerts/telegram.js';
import { createChecksQueue } from './modules/checks/queue.js';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const checksQueue = createChecksQueue(redis);
const telegram = config.TELEGRAM_BOT_TOKEN
  ? createTelegramClient({ token: config.TELEGRAM_BOT_TOKEN, apiUrl: config.TELEGRAM_API_URL })
  : null;

const registry = createRegistry('api');
const metricsServer = startMetricsServer(registry, config.METRICS_PORT);

const app = await buildApp(config, {
  metrics: createApiMetrics(registry),
  db,
  redis,
  checksQueue,
  telegram,
  readinessChecks: [
    { name: 'postgres', check: async () => void (await db.execute(sql`select 1`)) },
    { name: 'redis', check: async () => void (await redis.ping()) },
  ],
});

// Close connections after the server has stopped accepting requests.
app.addHook('onClose', async () => {
  metricsServer.close();
  await checksQueue.close();
  await Promise.all([pool.end(), redis.quit()]);
});

// Graceful shutdown: stop accepting requests, let in-flight ones finish, then exit.
const shutdown = async (signal: NodeJS.Signals) => {
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
};
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

try {
  await app.listen({ host: config.HOST, port: config.PORT });
} catch (err) {
  app.log.fatal({ err }, 'failed to start');
  process.exit(1);
}
