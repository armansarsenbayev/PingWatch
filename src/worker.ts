import { Worker } from 'bullmq';
import { pino } from 'pino';
import { loadWorkerConfig } from './config.js';
import { createDb } from './db/client.js';
import { loggerOptions } from './lib/logger.js';
import { createRedis } from './lib/redis.js';
import { createHttpChecker } from './modules/checks/http-checker.js';
import { createCheckProcessor } from './modules/checks/processor.js';
import { CHECKS_QUEUE, type CheckJobData } from './modules/checks/queue.js';
import { systemResolver } from './modules/checks/ssrf-guard.js';

const config = loadWorkerConfig();
const log = pino(loggerOptions(config)).child({ process: 'worker' });
const { db, pool } = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const checker = createHttpChecker({
  resolve: systemResolver,
  allowPrivate: config.ALLOW_PRIVATE_TARGETS,
});
const processCheck = createCheckProcessor(db, checker);

const worker = new Worker<CheckJobData>(CHECKS_QUEUE, (job) => processCheck(job.data), {
  connection: redis,
  concurrency: config.CHECK_WORKER_CONCURRENCY,
});

worker.on('completed', (job, result) => {
  if (result) log.debug({ jobId: job.id, monitorId: job.data.monitorId, result }, 'check done');
});
worker.on('failed', (job, err) => {
  log.error({ err, jobId: job?.id, monitorId: job?.data.monitorId }, 'check job failed');
});

// Graceful shutdown: worker.close() waits for checks that are already running.
const shutdown = async (signal: NodeJS.Signals) => {
  log.info({ signal }, 'shutting down');
  try {
    await worker.close();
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
