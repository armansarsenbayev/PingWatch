import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { incidents, monitors, users } from '../../db/schema.js';
import { formatIncidentMessage } from './messages.js';
import type { AlertJobData } from './queue.js';
import type { TelegramClient } from './telegram.js';

export type AlertOutcome = 'sent' | 'telegram_disabled' | 'no_chat_linked' | 'not_found';

export function createAlertProcessor(db: Db, telegram: TelegramClient | null) {
  return async function processAlert(data: AlertJobData): Promise<AlertOutcome> {
    const [row] = await db
      .select({
        incident: incidents,
        monitorName: monitors.name,
        url: monitors.url,
        chatId: users.telegramChatId,
      })
      .from(incidents)
      .innerJoin(monitors, eq(monitors.id, incidents.monitorId))
      .innerJoin(users, eq(users.id, monitors.userId))
      .where(eq(incidents.id, data.incidentId));

    if (!row) return 'not_found';
    if (!telegram) return 'telegram_disabled';
    if (!row.chatId) return 'no_chat_linked';

    await telegram.sendMessage(
      row.chatId,
      formatIncidentMessage({
        type: data.type,
        monitorName: row.monitorName,
        url: row.url,
        cause: row.incident.cause,
        startedAt: row.incident.startedAt,
        resolvedAt: row.incident.resolvedAt,
      }),
    );
    return 'sent';
  };
}
