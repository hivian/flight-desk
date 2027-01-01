import { ibkrResetEnd } from './broker/gateway-watchdog.ts';
import { MINUTE_MS } from '../../shared/time.ts';

// A cut this long brings the paper account in the live one's place: the live gateway's daily restart is over by then, or
// stuck (gateway-watchdog.ts counts as much).
const CUT_MS = 5 * MINUTE_MS;
// A link that comes and goes is one cut, until it has held this long.
const STEADY_MS = MINUTE_MS;

// IBKR's daily reset cuts the paper account as well: the five minutes count from its end.
function paperDue(from: number): number {
  const due = from + CUT_MS;
  const reset = ibkrResetEnd(from) ?? ibkrResetEnd(due);
  return reset === null ? due : reset + CUT_MS;
}

// The live account's cut, timed from one look to the next.
export function createOutageClock() {
  let from: number | null = null;
  let upSince: number | null = null;
  return {
    // When the paper account is due in the live one's place; null while the live one answers.
    look(now: number, answers: boolean): number | null {
      if (!answers) {
        upSince = null;
        from ??= now;
        return paperDue(from);
      }
      upSince ??= now;
      if (now - upSince >= STEADY_MS) from = null;
      return null;
    },
    // The paper account did not open: as long again before the next attempt.
    again(now: number): void {
      from = now;
    },
    reset(): void {
      from = null;
      upSince = null;
    },
  };
}
