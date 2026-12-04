import { startTestServer } from './test-server.js';

export interface SentMessage {
  token: string;
  chat_id: string;
  text: string;
}

/** Fake Telegram Bot API: records sendMessage calls and can be told to fail. */
export async function startFakeTelegram() {
  const sent: SentMessage[] = [];
  let failWith: number | null = null;
  const server = await startTestServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      if (failWith) {
        res.writeHead(failWith).end('{"ok":false}');
        return;
      }
      const token = /^\/bot([^/]+)\/sendMessage$/.exec(req.url ?? '')?.[1] ?? '';
      sent.push({ token, ...(JSON.parse(body) as Omit<SentMessage, 'token'>) });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
  });
  return {
    url: server.url,
    sent,
    failNextWith(status: number | null) {
      failWith = status;
    },
    close: server.close,
  };
}
