import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';

export const RAW_CHECKS_RETENTION_DAYS = 7;

/**
 * Rolls raw checks up into check_stats_hourly for every hour that starts at or after `since`.
 * Upsert on (monitor_id, hour): running it again recalculates the same hours, so the job is
 * idempotent and can safely include the current, still growing hour.
 */
export async function aggregateHourlyStats(db: Db, since: Date): Promise<number> {
  const result = await db.execute(sql`
    INSERT INTO check_stats_hourly (monitor_id, hour, total, failures, p50_ms, p95_ms)
    SELECT
      monitor_id,
      date_trunc('hour', checked_at) AS hour,
      count(*)::int AS total,
      count(*) FILTER (WHERE NOT is_up)::int AS failures,
      round(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms))::int AS p50_ms,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms))::int AS p95_ms
    FROM checks
    WHERE checked_at >= date_trunc('hour', ${since.toISOString()}::timestamptz)
    GROUP BY monitor_id, date_trunc('hour', checked_at)
    ON CONFLICT (monitor_id, hour) DO UPDATE SET
      total = EXCLUDED.total,
      failures = EXCLUDED.failures,
      p50_ms = EXCLUDED.p50_ms,
      p95_ms = EXCLUDED.p95_ms
  `);
  return result.rowCount ?? 0;
}

/** Deletes raw checks older than the retention window. Hourly stats are kept. */
export async function deleteOldChecks(db: Db, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - RAW_CHECKS_RETENTION_DAYS * 24 * 3600 * 1000);
  const result = await db.execute(
    sql`DELETE FROM checks WHERE checked_at < ${cutoff.toISOString()}::timestamptz`,
  );
  return result.rowCount ?? 0;
}
