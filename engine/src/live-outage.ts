import { ibkrResetEnd } from './broker/gateway-watchdog.ts';
import { MINUTE_MS } from '../../shared/time.ts';

// A cut this long brings another account in the place of the one cut off: a gateway's daily restart is over by then, or
// stuck (gateway-watchdog.ts counts as much).
const CUT_MS = 5 * MINUTE_MS;
// A link that comes and goes is one cut, until it has held this long.
const STEADY_MS = MINUTE_MS;

// IBKR's daily reset cuts both its accounts: the five minutes count from its end.
function dueAfter(from: number): number {
  const due = from + CUT_MS;
  const reset = ibkrResetEnd(from) ?? ibkrResetEnd(due);
  return reset === null ? due : reset + CUT_MS;
}

// The cut of the account in use, timed from one look to the next.
export function createOutageClock() {
  let from: number | null = null;
  let upSince: number | null = null;
  return {
    // When another account is due in its place; null while it answers.
    look(now: number, answers: boolean): number | null {
      if (!answers) {
        upSince = null;
        from ??= now;
        return dueAfter(from);
      }
      upSince ??= now;
      if (now - upSince >= STEADY_MS) from = null;
      return null;
    },
    // None opened: as long again before the next attempt.
    again(now: number): void {
      from = now;
    },
    reset(): void {
      from = null;
      upSince = null;
    },
  };
}
