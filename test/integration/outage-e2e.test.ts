import { Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { incidents, monitors, users } from '../../src/db/schema.js';
import { createAlertProcessor } from '../../src/modules/alerts/processor.js';
import {
  ALERTS_QUEUE,
  createAlertsQueue,
  type AlertJobData,
  type AlertsQueue,
} from '../../src/modules/alerts/queue.js';
import { createTelegramClient } from '../../src/modules/alerts/telegram.js';
import { createHttpChecker } from '../../src/modules/checks/http-checker.js';
import { createCheckProcessor } from '../../src/modules/checks/processor.js';
import { CHECKS_QUEUE, type CheckJobData } from '../../src/modules/checks/queue.js';
import { createScheduler } from '../../src/modules/checks/scheduler.js';
import { startFakeTelegram } from '../fake-telegram.js';
import { createTestApp, resetState, type TestContext } from '../helpers.js';
import { startTestServer } from '../test-server.js';

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline)
      throw new Error(`condition not met, last value: ${JSON.stringify(value)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * The whole chain with real queues and real BullMQ workers:
 * scheduler -> checks queue -> worker -> HTTP target -> incident -> alerts queue -> Telegram.
 */
describe('end to end: an outage is detected, alerted and resolved', () => {
  let ctx: TestContext;
  let alertsQueue: AlertsQueue;
  let telegram: Awaited<ReturnType<typeof startFakeTelegram>>;
  let target: Awaited<ReturnType<typeof startTestServer>>;
  let checksWorker: Worker;
  let alertsWorker: Worker;
  let healthy = true;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetState(ctx);
    await ctx.checksQueue.obliterate({ force: true });
    alertsQueue = createAlertsQueue(ctx.redis);
    await alertsQueue.obliterate({ force: true });
    telegram = await startFakeTelegram();
    target = await startTestServer((_req, res) => {
      res.writeHead(healthy ? 200 : 503).end(healthy ? 'ok' : 'maintenance');
    });

    const checker = createHttpChecker({ resolve: async () => ['127.0.0.1'], allowPrivate: true });
    const processCheck = createCheckProcessor(ctx.db, checker, alertsQueue);
    const processAlert = createAlertProcessor(
      ctx.db,
      createTelegramClient({ token: 'T', apiUrl: telegram.url }),
    );
    checksWorker = new Worker<CheckJobData>(CHECKS_QUEUE, (job) => processCheck(job.data), {
      connection: ctx.redis.duplicate(),
    });
    alertsWorker = new Worker<AlertJobData>(ALERTS_QUEUE, (job) => processAlert(job.data), {
      connection: ctx.redis.duplicate(),
    });
  });

  afterAll(async () => {
    await Promise.all([checksWorker.close(), alertsWorker.close()]);
    await alertsQueue.close();
    await ctx.close();
    await Promise.all([telegram.close(), target.close()]);
  });

  it('opens an incident after 3 failed checks and resolves it after 2 good ones', async () => {
    const [user] = await ctx.db
      .insert(users)
      .values({ email: 'owner@example.com', passwordHash: 'x', telegramChatId: '42' })
      .returning();
    const [monitor] = await ctx.db
      .insert(monitors)
      .values({ userId: user!.id, name: 'Checkout', url: `${target.url}/`, timeoutMs: 2000 })
      .returning();
    const scheduler = createScheduler(ctx.db, ctx.checksQueue);

    // Each round makes the monitor due, lets the scheduler queue it and waits for the worker.
    let rounds = 0;
    const round = async () => {
      rounds += 1;
      await ctx.db
        .update(monitors)
        .set({ nextCheckAt: new Date(Date.now() - 1000) })
        .where(eq(monitors.id, monitor!.id));
      expect(await scheduler.tick()).toBe(1);
      await waitFor(
        () => ctx.pool.query('select count(*)::int as n from checks'),
        (r) => (r.rows[0] as { n: number }).n === rounds,
      );
    };

    healthy = false;
    for (let i = 0; i < 3; i++) await round();
    await waitFor(
      async () => telegram.sent.length,
      (n) => n === 1,
    );
    expect(telegram.sent[0]).toMatchObject({ chat_id: '42' });
    expect(telegram.sent[0]!.text).toContain('Checkout is down');

    healthy = true;
    for (let i = 0; i < 2; i++) await round();
    await waitFor(
      async () => telegram.sent.length,
      (n) => n === 2,
    );
    expect(telegram.sent[1]!.text).toContain('Checkout is back up');

    const [incident] = await ctx.db.select().from(incidents);
    expect(incident!.resolvedAt).toBeInstanceOf(Date);
    expect(incident!.cause).toBe('expected status 200, got 503');
  });
});
