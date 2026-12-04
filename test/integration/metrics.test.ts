import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { incidents, monitors, users } from '../../src/db/schema.js';
import {
  createApiMetrics,
  createRegistry,
  createSchedulerMetrics,
  createWorkerMetrics,
  startMetricsServer,
} from '../../src/lib/metrics.js';
import { createSchedulerCollectors } from '../../src/modules/stats/collectors.js';
import {
  createTestApp,
  fakeResolver,
  resetState,
  testConfig,
  type TestContext,
} from '../helpers.js';

describe('metrics', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await resetState(ctx);
    await ctx.checksQueue.obliterate({ force: true });
  });

  it('records API requests by route pattern, not by raw URL', async () => {
    const registry = createRegistry('api');
    const metrics = createApiMetrics(registry);
    const app = await buildApp(testConfig, {
      db: ctx.db,
      redis: ctx.redis,
      checksQueue: ctx.checksQueue,
      resolve: fakeResolver,
      metrics,
    });
    await app.inject({ method: 'GET', url: '/health/live' });
    await app.inject({
      method: 'GET',
      url: '/api/v1/monitors/00000000-0000-4000-8000-000000000000',
    });
    await app.close();

    // Read the histogram as data, so the test does not depend on label order in the text format.
    const { values } = await metrics.httpDuration.get();
    const counts = values
      .filter((v) => v.metricName === 'http_request_duration_seconds_count')
      .map((v) => ({ route: v.labels.route, status: v.labels.status_code, count: v.value }));
    expect(counts).toEqual(
      expect.arrayContaining([
        { route: '/health/live', status: '200', count: 1 },
        { route: '/api/v1/monitors/:id', status: '401', count: 1 },
      ]),
    );
    expect(await registry.metrics()).not.toContain('00000000-0000-4000-8000-000000000000');
  });

  it('exposes scheduler lag, open incidents and queue depth on scrape', async () => {
    const [user] = await ctx.db
      .insert(users)
      .values({ email: 'owner@example.com', passwordHash: 'x' })
      .returning();
    const [overdue] = await ctx.db
      .insert(monitors)
      .values({
        userId: user!.id,
        name: 'late',
        url: 'https://example.com',
        nextCheckAt: new Date(Date.now() - 90_000),
      })
      .returning();
    await ctx.db.insert(incidents).values({ monitorId: overdue!.id });
    await ctx.checksQueue.add('check', { monitorId: overdue!.id, scheduledFor: '' });

    const registry = createRegistry('scheduler');
    createSchedulerMetrics(registry, createSchedulerCollectors(ctx.db, [ctx.checksQueue]));
    const text = await registry.metrics();

    expect(text).toContain('pingwatch_open_incidents{process="scheduler"} 1');
    expect(text).toContain(
      'pingwatch_queue_jobs{queue="checks",state="waiting",process="scheduler"} 1',
    );
    const lag = Number(/pingwatch_scheduler_lag_seconds\{[^}]*\} ([\d.]+)/.exec(text)?.[1]);
    expect(lag).toBeGreaterThanOrEqual(89);
    expect(lag).toBeLessThan(120);
  });

  it('serves /metrics on its own port and nothing else', async () => {
    const registry = createRegistry('worker');
    createWorkerMetrics(registry).checks.inc({ result: 'up' });
    const server = startMetricsServer(registry, 0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;

    const metrics = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(metrics.status).toBe(200);
    expect(await metrics.text()).toContain(
      'pingwatch_checks_total{result="up",process="worker"} 1',
    );
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(404);
    server.close();
  });
});
