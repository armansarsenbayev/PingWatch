import { pino } from 'pino';
import { loadWorkerConfig } from './config.js';
import { createDb } from './db/client.js';
import { loggerOptions } from './lib/logger.js';
import { createRegistry, createSchedulerMetrics, startMetricsServer } from './lib/metrics.js';
import { createRedis } from './lib/redis.js';
import { createAlertsQueue } from './modules/alerts/queue.js';
import { createChecksQueue } from './modules/checks/queue.js';
import { createScheduler } from './modules/checks/scheduler.js';
import {
  createMaintenanceQueue,
  registerMaintenanceSchedules,
} from './modules/stats/maintenance.js';
import { createSchedulerCollectors } from './modules/stats/collectors.js';

const config = loadWorkerConfig();
const log = pino(loggerOptions(config)).child({ process: 'scheduler' });
const { db, pool } = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const queue = createChecksQueue(redis);
const scheduler = createScheduler(db, queue, { log });
const maintenanceQueue = createMaintenanceQueue(redis);
await registerMaintenanceSchedules(maintenanceQueue);
const alertsQueue = createAlertsQueue(redis);

const registry = createRegistry('scheduler');
createSchedulerMetrics(
  registry,
  createSchedulerCollectors(db, [queue, alertsQueue, maintenanceQueue]),
);
const metricsServer = startMetricsServer(registry, config.METRICS_PORT);

scheduler.start(config.SCHEDULER_TICK_MS);
log.info({ tickMs: config.SCHEDULER_TICK_MS }, 'scheduler started');

const shutdown = async (signal: NodeJS.Signals) => {
  log.info({ signal }, 'shutting down');
  try {
    await scheduler.stop();
    metricsServer.close();
    await Promise.all([queue.close(), maintenanceQueue.close(), alertsQueue.close()]);
    await Promise.all([pool.end(), redis.quit()]);
    process.exit(0);
  } catch (err) {
    log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
};
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));
