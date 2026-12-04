import { UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTelegramClient } from '../../src/modules/alerts/telegram.js';
import { startFakeTelegram } from '../fake-telegram.js';

describe('telegram client', () => {
  let fake: Awaited<ReturnType<typeof startFakeTelegram>>;
  beforeAll(async () => {
    fake = await startFakeTelegram();
  });
  afterAll(async () => {
    await fake.close();
  });

  const client = () => createTelegramClient({ token: 'TEST:TOKEN', apiUrl: fake.url });

  it('sends an HTML message to the chat', async () => {
    fake.failNextWith(null);
    await client().sendMessage('12345', '<b>hello</b>');
    expect(fake.sent.at(-1)).toMatchObject({
      token: 'TEST:TOKEN',
      chat_id: '12345',
      text: '<b>hello</b>',
    });
  });

  it('does not retry a rejected message (4xx)', async () => {
    fake.failNextWith(403);
    await expect(client().sendMessage('1', 'x')).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('lets BullMQ retry temporary errors (429, 5xx)', async () => {
    for (const status of [429, 502]) {
      fake.failNextWith(status);
      const error = await client()
        .sendMessage('1', 'x')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnrecoverableError);
    }
    fake.failNextWith(null);
  });
});
