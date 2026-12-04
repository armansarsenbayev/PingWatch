import { eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { checks, monitors } from '../../db/schema.js';
import type { CheckResult, HttpChecker } from './http-checker.js';
import type { CheckJobData } from './queue.js';

/** Runs one check job: calls the target and stores the result. */
export function createCheckProcessor(db: Db, checker: Pick<HttpChecker, 'check'>) {
  return async function processCheck(data: CheckJobData): Promise<CheckResult | null> {
    const monitor = await db.query.monitors.findFirst({ where: eq(monitors.id, data.monitorId) });
    // Deleted or paused after the job was queued: nothing to do.
    if (!monitor || (monitor.isPaused && !data.manual)) return null;

    const result = await checker.check(monitor);

    await db.transaction(async (tx) => {
      await tx.insert(checks).values({ monitorId: monitor.id, ...result });
      await tx
        .update(monitors)
        .set({
          lastStatus: result.isUp ? 'up' : 'down',
          consecutiveFailures: result.isUp ? 0 : sql`${monitors.consecutiveFailures} + 1`,
          consecutiveSuccesses: result.isUp ? sql`${monitors.consecutiveSuccesses} + 1` : 0,
        })
        .where(eq(monitors.id, monitor.id));
    });
    return result;
  };
}
