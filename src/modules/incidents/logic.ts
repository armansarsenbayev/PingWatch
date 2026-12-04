/** Three failures in a row before we wake anyone up: one slow response is not an outage. */
export const OPEN_AFTER_FAILURES = 3;
/** Two good checks in a row before we call it fixed, so a flapping site does not spam alerts. */
export const RESOLVE_AFTER_SUCCESSES = 2;

export type IncidentAction = 'open' | 'resolve' | null;

export interface MonitorCounters {
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  hasOpenIncident: boolean;
}

export function decideIncident(state: MonitorCounters): IncidentAction {
  if (!state.hasOpenIncident && state.consecutiveFailures >= OPEN_AFTER_FAILURES) return 'open';
  if (state.hasOpenIncident && state.consecutiveSuccesses >= RESOLVE_AFTER_SUCCESSES) {
    return 'resolve';
  }
  return null;
}
