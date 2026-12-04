import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';

export const RANGES = { '24h': 24, '7d': 7 * 24, '30d': 30 * 24 } as const;
export type Range = keyof typeof RANGES;

const percent = (total: number, failures: number): number | null =>
  total === 0 ? null : Math.round(((total - failures) / total) * 100_000) / 1000;

export function createStatsService(db: Db) {
  return {
    /**
     * Uptime for 24 h, 7 d and 30 d comes from the hourly roll-up (counts add up exactly).
     * Latency percentiles cannot be added up, so p50/p95 for the last 24 h are computed
     * directly from raw checks; the hourly series carries per-hour percentiles.
     */
    async getStats(monitorId: string, range: Range, now: Date = new Date()) {
      const nowIso = now.toISOString();

      const uptimeRows = await db.execute<{ hours: number; total: number; failures: number }>(sql`
        SELECT w.hours, coalesce(sum(s.total), 0)::int AS total, coalesce(sum(s.failures), 0)::int AS failures
        FROM (VALUES (24), (168), (720)) AS w(hours)
        LEFT JOIN check_stats_hourly s
          ON s.monitor_id = ${monitorId}
          AND s.hour >= date_trunc('hour', ${nowIso}::timestamptz) - make_interval(hours => w.hours - 1)
        GROUP BY w.hours
      `);
      const uptime = Object.fromEntries(
        uptimeRows.rows.map((r) => [
          r.hours === 24 ? '24h' : r.hours === 168 ? '7d' : '30d',
          percent(r.total, r.failures),
        ]),
      ) as Record<Range, number | null>;

      const latencyRows = await db.execute<{ p50: number | null; p95: number | null }>(sql`
        SELECT
          round(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms))::int AS p50,
          round(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms))::int AS p95
        FROM checks
        WHERE monitor_id = ${monitorId}
          AND checked_at > ${nowIso}::timestamptz - interval '24 hours'
          AND latency_ms IS NOT NULL
      `);
      const latency = latencyRows.rows[0] ?? { p50: null, p95: null };

      const hourlyRows = await db.execute<{
        hour: Date | string;
        total: number;
        failures: number;
        p50_ms: number | null;
        p95_ms: number | null;
      }>(sql`
        SELECT hour, total, failures, p50_ms, p95_ms
        FROM check_stats_hourly
        WHERE monitor_id = ${monitorId}
          AND hour >= date_trunc('hour', ${nowIso}::timestamptz) - make_interval(hours => ${RANGES[range] - 1})
        ORDER BY hour
      `);

      return {
        range,
        uptimePercent: uptime,
        latencyMs24h: { p50: latency.p50, p95: latency.p95 },
        hourly: hourlyRows.rows.map((r) => ({
          hour: new Date(r.hour).toISOString(),
          total: r.total,
          failures: r.failures,
          uptimePercent: percent(r.total, r.failures),
          p50Ms: r.p50_ms,
          p95Ms: r.p95_ms,
        })),
      };
    },
  };
}

export type StatsService = ReturnType<typeof createStatsService>;
