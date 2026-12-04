import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checks, monitors, users } from '../../src/db/schema.js';
import { createHttpChecker } from '../../src/modules/checks/http-checker.js';
import { createCheckProcessor } from '../../src/modules/checks/processor.js';
import { createScheduler } from '../../src/modules/checks/scheduler.js';
import { createTestApp, resetState, type TestContext } from '../helpers.js';
import { demoRoutes, startTestServer } from '../test-server.js';

describe('scheduler and worker', () => {
  let ctx: TestContext;
  let server: Awaited<ReturnType<typeof startTestServer>>;
  let userId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    server = await startTestServer(demoRoutes);
  });
  afterAll(async () => {
    await server.close();
    await ctx.close();
  });
  beforeEach(async () => {
    await resetState(ctx);
    await ctx.checksQueue.obliterate({ force: true });
    const [user] = await ctx.db
      .insert(users)
      .values({ email: 'owner@example.com', passwordHash: 'x' })
      .returning();
    userId = user!.id;
  });

  const insertMonitor = async (values: Partial<typeof monitors.$inferInsert> = {}) => {
    const [m] = await ctx.db
      .insert(monitors)
      .values({ userId, name: 'demo', url: `${server.url}/ok`, timeoutMs: 1000, ...values })
      .returning();
    return m!;
  };

  describe('scheduler', () => {
    it('queues due monitors and moves next_check_at forward', async () => {
      const due = await insertMonitor({ intervalSec: 60 });
      await insertMonitor({ nextCheckAt: new Date(Date.now() + 60_000) }); // not due yet
      await insertMonitor({ isPaused: true }); // paused

      const now = new Date();
      expect(await createScheduler(ctx.db, ctx.checksQueue).tick(now)).toBe(1);

      const jobs = await ctx.checksQueue.getJobs(['waiting']);
      expect(jobs.map((j) => j.data.monitorId)).toEqual([due.id]);

      const after = await ctx.db.query.monitors.findFirst({ where: eq(monitors.id, due.id) });
      expect(after!.nextCheckAt.getTime()).toBe(now.getTime() + 60_000);
    });

    it('never queues a monitor twice when two schedulers run at the same time', async () => {
      for (let i = 0; i < 30; i++) await insertMonitor({ name: `m${i}` });
      const a = createScheduler(ctx.db, ctx.checksQueue);
      const b = createScheduler(ctx.db, ctx.checksQueue);

      const [countA, countB] = await Promise.all([a.tick(), b.tick()]);
      expect(countA + countB).toBe(30);
      expect(await ctx.checksQueue.getWaitingCount()).toBe(30);
    });
  });

  describe('check processor', () => {
    const processor = () =>
      createCheckProcessor(
        ctx.db,
        createHttpChecker({ resolve: async () => ['127.0.0.1'], allowPrivate: true }),
      );

    it('stores an up result and updates the monitor', async () => {
      const m = await insertMonitor();
      const result = await processor()({ monitorId: m.id, scheduledFor: new Date().toISOString() });
      expect(result?.isUp).toBe(true);

      const rows = await ctx.db.select().from(checks).where(eq(checks.monitorId, m.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ isUp: true, statusCode: 200 });

      const after = await ctx.db.query.monitors.findFirst({ where: eq(monitors.id, m.id) });
      expect(after).toMatchObject({ lastStatus: 'up', consecutiveSuccesses: 1 });
    });

    it('counts consecutive failures', async () => {
      const m = await insertMonitor({ url: `${server.url}/error` });
      const run = processor();
      for (let i = 0; i < 3; i++) {
        await run({ monitorId: m.id, scheduledFor: new Date().toISOString() });
      }
      const after = await ctx.db.query.monitors.findFirst({ where: eq(monitors.id, m.id) });
      expect(after).toMatchObject({
        lastStatus: 'down',
        consecutiveFailures: 3,
        consecutiveSuccesses: 0,
      });
    });

    it('skips a monitor that was paused after being queued', async () => {
      const m = await insertMonitor({ isPaused: true });
      expect(await processor()({ monitorId: m.id, scheduledFor: '' })).toBeNull();
    });
  });
});

describe('manual checks and history API', () => {
  let ctx: TestContext;
  let token: string;
  let monitorId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await resetState(ctx);
    await ctx.checksQueue.obliterate({ force: true });
    const credentials = { email: 'owner@example.com', password: 'correct-horse-battery' };
    await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: credentials });
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: credentials,
    });
    token = login.json<{ accessToken: string }>().accessToken;
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/monitors',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Example', url: 'https://example.com' },
    });
    monitorId = created.json<{ id: string }>().id;
  });

  const call = (method: 'GET' | 'POST', url: string) =>
    ctx.app.inject({ method, url: `/api/v1${url}`, headers: { authorization: `Bearer ${token}` } });

  it('queues a manual check and limits it to one per 10 seconds', async () => {
    const first = await call('POST', `/monitors/${monitorId}/check`);
    expect(first.statusCode).toBe(202);
    const { jobId } = first.json<{ jobId: string }>();
    const job = await ctx.checksQueue.getJob(jobId);
    expect(job?.data).toMatchObject({ monitorId, manual: true });

    expect((await call('POST', `/monitors/${monitorId}/check`)).statusCode).toBe(429);
  });

  it('returns check history newest first', async () => {
    const base = Date.now();
    await ctx.db.insert(checks).values([
      { monitorId, checkedAt: new Date(base - 2000), isUp: true, statusCode: 200, latencyMs: 40 },
      { monitorId, checkedAt: new Date(base - 1000), isUp: false, statusCode: 500, latencyMs: 90 },
    ]);
    const res = await call('GET', `/monitors/${monitorId}/checks?limit=10`);
    expect(res.statusCode).toBe(200);
    const items = res.json<{ items: { isUp: boolean }[] }>().items;
    expect(items.map((c) => c.isUp)).toEqual([false, true]);
  });
});
