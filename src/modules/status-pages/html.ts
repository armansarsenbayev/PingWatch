import type { PublicStatus } from './schemas.js';

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const headline: Record<PublicStatus['overall'], string> = {
  operational: 'All systems operational',
  degraded: 'Some systems are down',
  down: 'Major outage',
  unknown: 'No data yet',
};

const uptime = (value: number | null) => (value === null ? 'n/a' : `${value.toFixed(2)}%`);

/** Server rendered status page: plain HTML, no JavaScript, works without the API client. */
export function renderStatusPage(data: PublicStatus): string {
  const rows = data.monitors
    .map(
      (m) => `      <tr>
        <td>${escapeHtml(m.name)}</td>
        <td class="${m.status}">${m.status}</td>
        <td>${uptime(m.uptime24h)}</td>
        <td>${uptime(m.uptime30d)}</td>
      </tr>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="refresh" content="60">
  <title>${escapeHtml(data.title)} status</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; color: #111; }
    .banner { padding: 16px; border: 2px solid #111; margin-bottom: 24px; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid #ddd; }
    .up { color: #0a7d32; } .down { color: #b00020; font-weight: 600; } .unknown, .paused { color: #666; }
    footer { margin-top: 24px; color: #666; font-size: 13px; }
  </style>
</head>
<body>
  <h1>${escapeHtml(data.title)}</h1>
  <div class="banner">${headline[data.overall]}</div>
  <table>
    <thead><tr><th>Service</th><th>Status</th><th>Uptime 24h</th><th>Uptime 30d</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <footer>Updated ${escapeHtml(data.generatedAt)} · Powered by PingWatch</footer>
</body>
</html>`;
}
