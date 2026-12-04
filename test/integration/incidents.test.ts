import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { incidents, monitors, users } from '../../src/db/schema.js';
import { createAlertProcessor } from '../../src/modules/alerts/processor.js';
import { createAlertsQueue, type AlertsQueue } from '../../src/modules/alerts/queue.js';
import { createTelegramClient } from '../../src/modules/alerts/telegram.js';
import type { CheckResult } from '../../src/modules/checks/http-checker.js';
import { createCheckProcessor } from '../../src/modules/checks/processor.js';
import { startFakeTelegram } from '../fake-telegram.js';
import { createTestApp, resetState, type TestContext } from '../helpers.js';

const up: CheckResult = { isUp: true, statusCode: 200, latencyMs: 20, error: null };
const down: CheckResult = {
  isUp: false,
  statusCode: 503,
  latencyMs: 25,
  error: 'expected 200, got 503',
};

describe('incidents and alerts', () => {
  let ctx: TestContext;
  let alertsQueue: AlertsQueue;
  let telegram: Awaited<ReturnType<typeof startFakeTelegram>>;
  let monitorId: string;
  let next: CheckResult;

  beforeAll(async () => {
    telegram = await startFakeTelegram();
    ctx = await createTestApp();
    alertsQueue = createAlertsQueue(ctx.redis);
  });
  afterAll(async () => {
    await alertsQueue.close();
    await ctx.close();
    await telegram.close();
  });
  beforeEach(async () => {
    await resetState(ctx);
    await alertsQueue.obliterate({ force: true });
    telegram.sent.length = 0;
    const [user] = await ctx.db
      .insert(users)
      .values({ email: 'owner@example.com', passwordHash: 'x', telegramChatId: '777' })
      .returning();
    const [monitor] = await ctx.db
      .insert(monitors)
      .values({ userId: user!.id, name: 'Shop API', url: 'https://example.com' })
      .returning();
    monitorId = monitor!.id;
  });

  // The checker is replaced by a stub so each test decides what the "site" returns.
  const runCheck = (result: CheckResult) => {
    next = result;
    const processor = createCheckProcessor(ctx.db, { check: async () => next }, alertsQueue);
    return processor({ monitorId, scheduledFor: new Date().toISOString() });
  };
  const openIncidents = () =>
    ctx.db.select().from(incidents).where(eq(incidents.monitorId, monitorId));

  it('opens an incident only after 3 failures in a row', async () => {
    await runCheck(down);
    await runCheck(down);
    expect(await openIncidents()).toHaveLength(0);

    await runCheck(down);
    const rows = await openIncidents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ resolvedAt: null, cause: 'expected 200, got 503' });

    const jobs = await alertsQueue.getJobs(['waiting']);
    expect(jobs.map((j) => j.data.type)).toEqual(['incident_opened']);
  });

  it('does not open a second incident while one is open', async () => {
    for (let i = 0; i < 6; i++) await runCheck(down);
    expect(await openIncidents()).toHaveLength(1);
    expect(await alertsQueue.getWaitingCount()).toBe(1);
  });

  it('a single success does not reset a flapping site', async () => {
    for (let i = 0; i < 3; i++) await runCheck(down);
    await runCheck(up);
    await runCheck(down);
    const rows = await openIncidents();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.resolvedAt).toBeNull();
  });

  it('resolves after 2 successes and queues a recovery alert', async () => {
    for (let i = 0; i < 3; i++) await runCheck(down);
    await runCheck(up);
    await runCheck(up);
    const [incident] = await openIncidents();
    expect(incident!.resolvedAt).toBeInstanceOf(Date);
    const types = (await alertsQueue.getJobs(['waiting'])).map((j) => j.data.type).sort();
    expect(types).toEqual(['incident_opened', 'incident_resolved']);
  });

  it('delivers the alert to the owner chat in Telegram', async () => {
    for (let i = 0; i < 3; i++) await runCheck(down);
    const [job] = await alertsQueue.getJobs(['waiting']);
    const processAlert = createAlertProcessor(
      ctx.db,
      createTelegramClient({ token: 'T', apiUrl: telegram.url }),
    );
    expect(await processAlert(job!.data)).toBe('sent');
    expect(telegram.sent).toHaveLength(1);
    expect(telegram.sent[0]).toMatchObject({ chat_id: '777' });
    expect(telegram.sent[0]!.text).toContain('Shop API is down');
  });

  it('skips the alert when the owner has not linked Telegram', async () => {
    await ctx.db.update(users).set({ telegramChatId: null });
    for (let i = 0; i < 3; i++) await runCheck(down);
    const [job] = await alertsQueue.getJobs(['waiting']);
    const processAlert = createAlertProcessor(
      ctx.db,
      createTelegramClient({ token: 'T', apiUrl: telegram.url }),
    );
    expect(await processAlert(job!.data)).toBe('no_chat_linked');
    expect(telegram.sent).toHaveLength(0);
  });
});
