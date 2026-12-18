import type { ObservationWindow } from './schemas.ts';
import { DAY_MS } from './time.ts';

// How far a window of observation has gone at `at`: its day, from the first, out of its days.
export const observationProgress = (window: ObservationWindow, at: number) => ({
  day: Math.max(1, Math.ceil((Math.min(at, window.until) - window.since) / DAY_MS)),
  days: Math.round((window.until - window.since) / DAY_MS),
});
