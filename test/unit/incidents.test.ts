import { describe, expect, it } from 'vitest';
import { formatDuration, formatIncidentMessage } from '../../src/modules/alerts/messages.js';
import { decideIncident } from '../../src/modules/incidents/logic.js';

describe('decideIncident', () => {
  it.each([
    [{ consecutiveFailures: 1, consecutiveSuccesses: 0, hasOpenIncident: false }, null],
    [{ consecutiveFailures: 2, consecutiveSuccesses: 0, hasOpenIncident: false }, null],
    [{ consecutiveFailures: 3, consecutiveSuccesses: 0, hasOpenIncident: false }, 'open'],
    [{ consecutiveFailures: 7, consecutiveSuccesses: 0, hasOpenIncident: true }, null],
    [{ consecutiveFailures: 0, consecutiveSuccesses: 1, hasOpenIncident: true }, null],
    [{ consecutiveFailures: 0, consecutiveSuccesses: 2, hasOpenIncident: true }, 'resolve'],
    [{ consecutiveFailures: 0, consecutiveSuccesses: 5, hasOpenIncident: false }, null],
  ] as const)('%o -> %s', (state, expected) => {
    expect(decideIncident(state)).toBe(expected);
  });
});

describe('alert messages', () => {
  it('formats durations', () => {
    expect(formatDuration(30_000)).toBe('1 min');
    expect(formatDuration(45 * 60_000)).toBe('45 min');
    expect(formatDuration(120 * 60_000)).toBe('2 h');
    expect(formatDuration(135 * 60_000)).toBe('2 h 15 min');
  });

  it('escapes HTML in monitor names', () => {
    const text = formatIncidentMessage({
      type: 'incident_opened',
      monitorName: '<script>',
      url: 'https://example.com/?a=1&b=2',
      cause: 'timed out after 1000 ms',
      startedAt: new Date('2026-11-23T10:00:00Z'),
      resolvedAt: null,
    });
    expect(text).toContain('&lt;script&gt; is down');
    expect(text).toContain('a=1&amp;b=2');
    expect(text).toContain('Reason: timed out after 1000 ms');
  });

  it('reports downtime when resolved', () => {
    const text = formatIncidentMessage({
      type: 'incident_resolved',
      monitorName: 'API',
      url: 'https://example.com',
      cause: null,
      startedAt: new Date('2026-11-23T10:00:00Z'),
      resolvedAt: new Date('2026-11-23T10:12:00Z'),
    });
    expect(text).toContain('API is back up');
    expect(text).toContain('Downtime: 12 min');
  });
});
