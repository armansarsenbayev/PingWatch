import { describe, expect, it } from 'vitest';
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
