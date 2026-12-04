const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
}

export interface IncidentMessageInput {
  type: 'incident_opened' | 'incident_resolved';
  monitorName: string;
  url: string;
  cause: string | null;
  startedAt: Date;
  resolvedAt: Date | null;
}

export function formatIncidentMessage(input: IncidentMessageInput): string {
  const name = escapeHtml(input.monitorName);
  const url = escapeHtml(input.url);
  if (input.type === 'incident_opened') {
    return [
      `🔴 <b>${name} is down</b>`,
      url,
      input.cause ? `Reason: ${escapeHtml(input.cause)}` : null,
      `Since ${input.startedAt.toISOString()}`,
    ]
      .filter(Boolean)
      .join('\n');
  }
  const downtime = formatDuration(
    (input.resolvedAt ?? new Date()).getTime() - input.startedAt.getTime(),
  );
  return [`🟢 <b>${name} is back up</b>`, url, `Downtime: ${downtime}`].join('\n');
}
