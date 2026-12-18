import type { AlertLog } from './alert-log.ts';
import { activeAlerts, type Alert, type Snapshot } from './alerts.ts';
import type { Notify } from './hermes.ts';
import { DAY_MS, MINUTE_MS, PARIS_TIME_ZONE } from '../../../shared/time.ts';
import { parisDay } from '../../../shared/time.ts';
import { messageOf } from '../../../shared/errors.ts';

const REMIND_AFTER_MS = DAY_MS;
// A failed send waits this long before the next try, instead of one try per pass while Hermes is down.
const RETRY_AFTER_FAILURE_MS = 5 * MINUTE_MS;
const DAY_FORMAT = new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS_TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric' });

type MonitorDeps = {
  // The account as the desk sees it now; the day is worked out here.
  read: () => Omit<Snapshot, 'day' | 'today'>;
  notify: Notify;
  log: AlertLog;
  now: () => number;
};

// One pass over the account: the alerts that hold now.
export function createMonitor({ read, notify, log, now }: MonitorDeps) {
  return async function check(): Promise<Alert[]> {
    const at = now();
    const snapshot: Snapshot = {
      ...read(),
      day: DAY_FORMAT.format(at),
      today: parisDay(at),
    };
    return deliver(activeAlerts(snapshot), notify, log, at, REMIND_AFTER_MS);
  };
}

// Sends what is new, and sends again what still holds `remindAfterMs` after its last delivery. A failed send is
// retried a few minutes later.
// As remindAfterMs: sent once, never again.
export const ONCE = Number.POSITIVE_INFINITY;

export async function deliver(due: readonly Alert[], notify: Notify, log: AlertLog, at: number, remindAfterMs: number): Promise<Alert[]> {
  const sent: Alert[] = [];
  for (const alert of due) {
    const delivered = log.lastDelivered(alert.key);
    const failed = log.lastFailed(alert.key);
    if (delivered !== null && at - delivered < remindAfterMs) continue;
    if (failed !== null && failed > (delivered ?? 0) && at - failed < RETRY_AFTER_FAILURE_MS) continue;
    try {
      await notify(alert);
      log.record(alert, null, at);
      sent.push(alert);
    } catch (failure) {
      log.record(alert, messageOf(failure), at);
    }
  }
  return sent;
}
