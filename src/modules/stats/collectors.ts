import type { JobType } from 'bullmq';
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import type { SchedulerCollectors } from '../../lib/metrics.js';

interface CountableQueue {
  name: string;
  getJobCounts: (...states: JobType[]) => Promise<Record<string, number>>;
}

export function createSchedulerCollectors(db: Db, queues: CountableQueue[]): SchedulerCollectors {
  return {
    async queueCounts() {
      const entries = await Promise.all(
        queues.map(
          async (q) =>
            [q.name, await q.getJobCounts('waiting', 'active', 'delayed', 'failed')] as const,
        ),
      );
      return Object.fromEntries(entries);
    },
    async schedulerLagSeconds() {
      const { rows } = await db.execute<{ lag: number | null }>(sql`
        SELECT extract(epoch FROM now() - min(next_check_at))::float AS lag
        FROM monitors
        WHERE is_paused = false AND next_check_at < now()
      `);
      return Math.max(0, rows[0]?.lag ?? 0);
    },
    async openIncidents() {
      const { rows } = await db.execute<{ open: number }>(
        sql`SELECT count(*)::int AS open FROM incidents WHERE resolved_at IS NULL`,
      );
      return rows[0]?.open ?? 0;
    },
  };
}
