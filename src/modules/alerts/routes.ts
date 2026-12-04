import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import type { TelegramClient } from './telegram.js';

export interface AlertRoutesOptions {
  db: Db;
  telegram: TelegramClient | null;
}

export const alertRoutes: FastifyPluginAsyncZod<AlertRoutesOptions> = async (app, opts) => {
  app.post(
    '/alerts/test',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: { max: 3, timeWindow: '1 minute' } },
      schema: {
        tags: ['alerts'],
        security: [{ bearerAuth: [] }],
        response: { 200: z.object({ sent: z.literal(true) }) },
      },
    },
    async (request) => {
      if (!opts.telegram) {
        throw new AppError(503, 'telegram_disabled', 'Telegram alerts are not configured');
      }
      const user = await opts.db.query.users.findFirst({ where: eq(users.id, request.user.sub) });
      if (!user?.telegramChatId) {
        throw new AppError(409, 'chat_not_linked', 'Set telegramChatId with PATCH /me first');
      }
      await opts.telegram.sendMessage(
        user.telegramChatId,
        '✅ <b>PingWatch test alert</b>\nAlerts for your monitors will arrive in this chat.',
      );
      return { sent: true as const };
    },
  );
};
