import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Db } from '../../db/client.js';
import { aggregateHourlyStats, deleteOldChecks } from './aggregate.js';

export const MAINTENANCE_QUEUE = 'maintenance';

export type MaintenanceJobName = 'aggregate-hourly' | 'delete-old-checks';

export type MaintenanceQueue = Queue<Record<string, never>, number, MaintenanceJobName>;

export function createMaintenanceQueue(redis: Redis): MaintenanceQueue {
  return new Queue(MAINTENANCE_QUEUE, {
    connection: redis,
    defaultJobOptions: { removeOnComplete: 100, removeOnFail: 100 },
  });
}

/**
 * Registers the periodic jobs. BullMQ job schedulers are stored in Redis under a fixed id,
 * so running this from several scheduler replicas still creates each schedule once.
 */
export async function registerMaintenanceSchedules(queue: MaintenanceQueue): Promise<void> {
  await queue.upsertJobScheduler(
    'aggregate-hourly',
    { pattern: '*/5 * * * *' },
    {
      name: 'aggregate-hourly',
      data: {},
    },
  );
  await queue.upsertJobScheduler(
    'delete-old-checks',
    { pattern: '30 3 * * *', tz: 'UTC' },
    {
      name: 'delete-old-checks',
      data: {},
    },
  );
}

export function createMaintenanceProcessor(db: Db) {
  return async function processMaintenance(name: MaintenanceJobName): Promise<number> {
    if (name === 'aggregate-hourly') {
      // The previous hour is included so checks that landed just after the hour turned are counted.
      return aggregateHourlyStats(db, new Date(Date.now() - 3600 * 1000));
    }
    return deleteOldChecks(db);
  };
}
