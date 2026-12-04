import { UnrecoverableError } from 'bullmq';

export interface TelegramOptions {
  token: string;
  apiUrl: string;
  timeoutMs?: number;
}

/**
 * Minimal Telegram Bot API client. The bot token is part of the URL,
 * so the URL is never logged.
 */
export function createTelegramClient(options: TelegramOptions) {
  const endpoint = `${options.apiUrl.replace(/\/$/, '')}/bot${options.token}/sendMessage`;

  return {
    async sendMessage(chatId: string, html: string): Promise<void> {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: html,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
      if (res.ok) return;

      // 4xx (wrong chat id, bot blocked by the user) will not fix itself: do not retry.
      // 429 and 5xx are temporary: throw a normal error and let BullMQ retry with backoff.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        throw new UnrecoverableError(`Telegram rejected the message (HTTP ${res.status})`);
      }
      throw new Error(`Telegram API is unavailable (HTTP ${res.status})`);
    },
  };
}

export type TelegramClient = ReturnType<typeof createTelegramClient>;
