import { Worker } from 'bullmq';
import { pino } from 'pino';
import { loadWorkerConfig } from './config.js';
import { createDb } from './db/client.js';
import { loggerOptions } from './lib/logger.js';
import { createRegistry, createWorkerMetrics, startMetricsServer } from './lib/metrics.js';
import { createRedis } from './lib/redis.js';
import { createAlertProcessor, type AlertOutcome } from './modules/alerts/processor.js';
import { ALERTS_QUEUE, createAlertsQueue, type AlertJobData } from './modules/alerts/queue.js';
import { createTelegramClient } from './modules/alerts/telegram.js';
import { createHttpChecker, type CheckResult } from './modules/checks/http-checker.js';
import { createCheckProcessor } from './modules/checks/processor.js';
import { CHECKS_QUEUE, type CheckJobData } from './modules/checks/queue.js';
import { systemResolver } from './modules/checks/ssrf-guard.js';
import {
  createMaintenanceProcessor,
  MAINTENANCE_QUEUE,
  type MaintenanceJobName,
} from './modules/stats/maintenance.js';

const config = loadWorkerConfig();
const log = pino(loggerOptions(config)).child({ process: 'worker' });
const registry = createRegistry('worker');
const metrics = createWorkerMetrics(registry);
const metricsServer = startMetricsServer(registry, config.METRICS_PORT);
const { db, pool } = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const checker = createHttpChecker({
  resolve: systemResolver,
  allowPrivate: config.ALLOW_PRIVATE_TARGETS,
});
const alertsQueue = createAlertsQueue(redis);
const processCheck = createCheckProcessor(db, checker, alertsQueue);
const telegram = config.TELEGRAM_BOT_TOKEN
  ? createTelegramClient({ token: config.TELEGRAM_BOT_TOKEN, apiUrl: config.TELEGRAM_API_URL })
  : null;
if (!telegram)
  log.warn('TELEGRAM_BOT_TOKEN is not set: incidents are recorded, alerts are not sent');
const processAlert = createAlertProcessor(db, telegram);

const worker = new Worker<CheckJobData, CheckResult | null>(
  CHECKS_QUEUE,
  (job) => processCheck(job.data),
  {
    connection: redis,
    concurrency: config.CHECK_WORKER_CONCURRENCY,
  },
);

// Alerts have their own queue: a slow Telegram API never delays the checks.
const alertWorker = new Worker<AlertJobData, AlertOutcome>(
  ALERTS_QUEUE,
  (job) => processAlert(job.data),
  {
    connection: redis,
    concurrency: 5,
  },
);
alertWorker.on('completed', (job, outcome) => {
  metrics.alerts.inc({ result: outcome });
  log.info({ jobId: job.id, type: job.data.type, outcome }, 'alert processed');
});
alertWorker.on('failed', (job, err) => {
  metrics.alerts.inc({ result: 'failed' });
  log.warn({ err, jobId: job?.id, attempt: job?.attemptsMade }, 'alert delivery failed');
});

// Periodic jobs: hourly roll-up every 5 minutes and deletion of old raw checks once a day.
const processMaintenance = createMaintenanceProcessor(db);
const maintenanceWorker = new Worker<Record<string, never>, number, MaintenanceJobName>(
  MAINTENANCE_QUEUE,
  (job) => processMaintenance(job.name),
  { connection: redis, concurrency: 1 },
);
maintenanceWorker.on('completed', (job, rows) => {
  log.info({ job: job.name, rows }, 'maintenance job done');
});
maintenanceWorker.on('failed', (job, err) => {
  log.error({ err, job: job?.name }, 'maintenance job failed');
});

worker.on('completed', (job, result) => {
  if (!result) return;
  metrics.checks.inc({ result: result.isUp ? 'up' : 'down' });
  if (result.latencyMs !== null) metrics.checkLatency.observe(result.latencyMs / 1000);
  log.debug({ jobId: job.id, monitorId: job.data.monitorId, result }, 'check done');
});
worker.on('failed', (job, err) => {
  log.error({ err, jobId: job?.id, monitorId: job?.data.monitorId }, 'check job failed');
});

// Graceful shutdown: worker.close() waits for checks that are already running.
const shutdown = async (signal: NodeJS.Signals) => {
  log.info({ signal }, 'shutting down');
  try {
    await Promise.all([worker.close(), alertWorker.close(), maintenanceWorker.close()]);
    await alertsQueue.close();
    metricsServer.close();
    await Promise.all([checker.close(), pool.end(), redis.quit()]);
    process.exit(0);
  } catch (err) {
    log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
};
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

log.info({ concurrency: config.CHECK_WORKER_CONCURRENCY }, 'worker started');
