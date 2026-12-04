import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { checks, incidents, monitors } from '../../db/schema.js';
import { alertJobId, type AlertJobData, type AlertsQueue } from '../alerts/queue.js';
import { decideIncident } from '../incidents/logic.js';
import type { CheckResult, HttpChecker } from './http-checker.js';
import type { CheckJobData } from './queue.js';

/** Runs one check job: calls the target, stores the result, opens or resolves incidents. */
export function createCheckProcessor(
  db: Db,
  checker: Pick<HttpChecker, 'check'>,
  alertsQueue?: Pick<AlertsQueue, 'add'>,
) {
  return async function processCheck(data: CheckJobData): Promise<CheckResult | null> {
    const monitor = await db.query.monitors.findFirst({ where: eq(monitors.id, data.monitorId) });
    // Deleted or paused after the job was queued: nothing to do.
    if (!monitor || (monitor.isPaused && !data.manual)) return null;

    const result = await checker.check(monitor);

    const alert = await db.transaction(async (tx): Promise<AlertJobData | null> => {
      await tx.insert(checks).values({ monitorId: monitor.id, ...result });
      const [counters] = await tx
        .update(monitors)
        .set({
          lastStatus: result.isUp ? 'up' : 'down',
          consecutiveFailures: result.isUp ? 0 : sql`${monitors.consecutiveFailures} + 1`,
          consecutiveSuccesses: result.isUp ? sql`${monitors.consecutiveSuccesses} + 1` : 0,
        })
        .where(eq(monitors.id, monitor.id))
        .returning({
          consecutiveFailures: monitors.consecutiveFailures,
          consecutiveSuccesses: monitors.consecutiveSuccesses,
        });

      const [open] = await tx
        .select({ id: incidents.id })
        .from(incidents)
        .where(and(eq(incidents.monitorId, monitor.id), isNull(incidents.resolvedAt)))
        .for('update');

      const action = decideIncident({ ...counters!, hasOpenIncident: Boolean(open) });
      if (action === 'open') {
        const [created] = await tx
          .insert(incidents)
          .values({ monitorId: monitor.id, cause: result.error })
          .onConflictDoNothing() // the unique index already has an open incident
          .returning({ id: incidents.id });
        return created ? { type: 'incident_opened', incidentId: created.id } : null;
      }
      if (action === 'resolve' && open) {
        await tx.update(incidents).set({ resolvedAt: new Date() }).where(eq(incidents.id, open.id));
        return { type: 'incident_resolved', incidentId: open.id };
      }
      return null;
    });

    // Queued after the commit: an alert never points at an incident that was rolled back.
    if (alert && alertsQueue) {
      await alertsQueue.add(alert.type, alert, { jobId: alertJobId(alert) });
    }
    return result;
  };
}
