import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkStatsHourly, checks, monitors, users } from '../../src/db/schema.js';
import { aggregateHourlyStats, deleteOldChecks } from '../../src/modules/stats/aggregate.js';
import {
  createMaintenanceQueue,
  registerMaintenanceSchedules,
} from '../../src/modules/stats/maintenance.js';
import { createStatsService } from '../../src/modules/stats/service.js';
import { createTestApp, resetState, type TestContext } from '../helpers.js';

const HOUR = 3600 * 1000;
// Fixed "now" so the expected hours are easy to read.
const now = new Date('2026-11-23T12:30:00Z');
const at = (iso: string) => new Date(iso);

describe('stats', () => {
  let ctx: TestContext;
  let monitorId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await resetState(ctx);
    const [user] = await ctx.db
      .insert(users)
      .values({ email: 'owner@example.com', passwordHash: 'x' })
      .returning();
    const [monitor] = await ctx.db
      .insert(monitors)
      .values({ userId: user!.id, name: 'API', url: 'https://example.com' })
      .returning();
    monitorId = monitor!.id;
  });

  const insertChecks = (rows: { at: string; up: boolean; ms: number | null }[]) =>
    ctx.db.insert(checks).values(
      rows.map((r) => ({
        monitorId,
        checkedAt: at(r.at),
        isUp: r.up,
        statusCode: r.up ? 200 : 500,
        latencyMs: r.ms,
      })),
    );

  describe('aggregateHourlyStats', () => {
    it('rolls checks up per hour with failures and percentiles', async () => {
      // 11:00 hour: latencies 10..100 ms, one failure. 12:00 hour: two checks.
      await insertChecks([
        ...Array.from({ length: 10 }, (_, i) => ({
          at: `2026-11-23T11:${String(i * 5).padStart(2, '0')}:00Z`,
          up: i !== 9,
          ms: (i + 1) * 10,
        })),
        { at: '2026-11-23T12:01:00Z', up: true, ms: 50 },
        { at: '2026-11-23T12:02:00Z', up: true, ms: 70 },
      ]);

      await aggregateHourlyStats(ctx.db, at('2026-11-23T11:00:00Z'));
      const rows = await ctx.db.select().from(checkStatsHourly).orderBy(checkStatsHourly.hour);

      expect(rows).toHaveLength(2);
      // percentile_cont interpolates: p50 of 10..100 is 55. p95 is 95.5 in exact math, but
      // percentile_cont works in double precision (95.4999...), so it rounds to 95.
      expect(rows[0]).toMatchObject({ total: 10, failures: 1, p50Ms: 55, p95Ms: 95 });
      expect(rows[1]).toMatchObject({ total: 2, failures: 0, p50Ms: 60 });
    });

    it('is idempotent: running twice gives the same numbers', async () => {
      await insertChecks([{ at: '2026-11-23T12:01:00Z', up: false, ms: 300 }]);
      await aggregateHourlyStats(ctx.db, at('2026-11-23T12:00:00Z'));
      await insertChecks([{ at: '2026-11-23T12:10:00Z', up: true, ms: 100 }]);
      await aggregateHourlyStats(ctx.db, at('2026-11-23T12:00:00Z'));

      const rows = await ctx.db.select().from(checkStatsHourly);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ total: 2, failures: 1 });
    });
  });

  it('deletes raw checks older than 7 days and keeps the hourly stats', async () => {
    await insertChecks([
      { at: new Date(now.getTime() - 8 * 24 * HOUR).toISOString(), up: true, ms: 10 },
      { at: new Date(now.getTime() - 1 * HOUR).toISOString(), up: true, ms: 10 },
    ]);
    await aggregateHourlyStats(ctx.db, new Date(now.getTime() - 9 * 24 * HOUR));
    expect(await deleteOldChecks(ctx.db, now)).toBe(1);
    expect(await ctx.db.select().from(checks)).toHaveLength(1);
    expect(await ctx.db.select().from(checkStatsHourly)).toHaveLength(2);
  });

  it('computes uptime for 24h, 7d and 30d windows', async () => {
    await ctx.db.insert(checkStatsHourly).values([
      // within 24 h: 100 checks, 1 failure
      { monitorId, hour: at('2026-11-23T12:00:00Z'), total: 100, failures: 1 },
      // 3 days ago: 100 checks, 9 failures (counts for 7d and 30d)
      { monitorId, hour: at('2026-11-20T12:00:00Z'), total: 100, failures: 9 },
      // 20 days ago: 200 checks, 0 failures (counts only for 30d)
      { monitorId, hour: at('2026-11-03T12:00:00Z'), total: 200, failures: 0 },
    ]);
    const stats = await createStatsService(ctx.db).getStats(monitorId, '7d', now);
    expect(stats.uptimePercent).toEqual({ '24h': 99, '7d': 95, '30d': 97.5 });
    expect(stats.hourly.map((h) => h.hour)).toEqual([
      '2026-11-20T12:00:00.000Z',
      '2026-11-23T12:00:00.000Z',
    ]);
  });

  it('returns null uptime when there is no data yet', async () => {
    const stats = await createStatsService(ctx.db).getStats(monitorId, '24h', now);
    expect(stats.uptimePercent).toEqual({ '24h': null, '7d': null, '30d': null });
    expect(stats.latencyMs24h).toEqual({ p50: null, p95: null });
  });

  it('registers each maintenance schedule once, even when called twice', async () => {
    const queue = createMaintenanceQueue(ctx.redis);
    await registerMaintenanceSchedules(queue);
    await registerMaintenanceSchedules(queue);
    const schedulers = await queue.getJobSchedulers();
    expect(schedulers.map((s) => s.key).sort()).toEqual(['aggregate-hourly', 'delete-old-checks']);
    await queue.close();
  });

  it('serves stats only to the owner', async () => {
    const register = (email: string) =>
      ctx.app
        .inject({
          method: 'POST',
          url: '/api/v1/auth/register',
          payload: { email, password: 'correct-horse-battery' },
        })
        .then(() =>
          ctx.app.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            payload: { email, password: 'correct-horse-battery' },
          }),
        )
        .then((r) => r.json<{ accessToken: string }>().accessToken);

    const owner = await register('me@example.com');
    const other = await register('other@example.com');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/monitors',
      headers: { authorization: `Bearer ${owner}` },
      payload: { name: 'Mine', url: 'https://example.com' },
    });
    const id = created.json<{ id: string }>().id;

    const mine = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/monitors/${id}/stats?range=30d`,
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(mine.statusCode).toBe(200);
    expect(mine.json()).toMatchObject({ range: '30d', hourly: [] });

    const theirs = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/monitors/${id}/stats`,
      headers: { authorization: `Bearer ${other}` },
    });
    expect(theirs.statusCode).toBe(404);
  });
});
