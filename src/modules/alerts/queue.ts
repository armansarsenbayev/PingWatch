import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

export const ALERTS_QUEUE = 'alerts';

export interface AlertJobData {
  type: 'incident_opened' | 'incident_resolved';
  incidentId: string;
}

export type AlertsQueue = Queue<AlertJobData>;

export function createAlertsQueue(redis: Redis): AlertsQueue {
  return new Queue<AlertJobData>(ALERTS_QUEUE, {
    connection: redis,
    defaultJobOptions: {
      // Telegram can be briefly unavailable: retry 5 times, waiting 5 s, 10 s, 20 s, ...
      attempts: 5,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
}

/** One alert per incident event, even if the processor runs twice. */
export const alertJobId = (data: AlertJobData): string => `${data.type}_${data.incidentId}`;
