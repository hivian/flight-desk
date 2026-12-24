import type { AlertLog } from './alert-log.ts';
import { activeAlerts, type Alert, type Snapshot } from './alerts.ts';
import type { Notify } from './hermes.ts';
import { DAY_MS, MINUTE_MS, deskTimeZone } from '../../../shared/time.ts';
import { LOCALE } from '../../../shared/text.ts';
import { deskDay } from '../../../shared/time.ts';
import { messageOf } from '../../../shared/errors.ts';

const REMIND_AFTER_MS = DAY_MS;
// A failed send waits this long before the next try, instead of one try per pass while Hermes is down.
const RETRY_AFTER_FAILURE_MS = 5 * MINUTE_MS;
const DAY_FORMAT = new Intl.DateTimeFormat(LOCALE, { timeZone: deskTimeZone, day: 'numeric', month: 'short', year: 'numeric' });

// Where an alert goes: the page always, Hermes' alert route (Discord) and mail when set. Each keeps its own record in
// the alert log, its keys under its prefix (the page's bare, as the alerts the trader received): one down is tried
// again without sending again on the others. `wanted`: whether the trader takes this alert there, always when left out.
export type Channel = { prefix: string; notify: Notify; wanted?: (alert: Alert) => boolean };
export const CHANNEL_PREFIX = { page: '', hermes: 'hermes:', mail: 'mail:' } as const;
export const onChannel = (prefix: string, { key, message }: Alert): Alert => ({ key: `${prefix}${key}`, message });

type MonitorDeps = {
  // The account as the desk sees it now; the day is worked out here.
  read: () => Omit<Snapshot, 'day' | 'today'>;
  channels: () => Channel[];
  log: AlertLog;
  now: () => number;
};

// One pass over the account: the alerts that hold now, on each channel; what was sent, under each channel's keys.
export function createMonitor({ read, channels, log, now }: MonitorDeps) {
  return async function check(): Promise<Alert[]> {
    const at = now();
    const snapshot: Snapshot = {
      ...read(),
      day: DAY_FORMAT.format(at),
      today: deskDay(at),
    };
    const due = activeAlerts(snapshot);
    const sent: Alert[] = [];
    for (const { prefix, notify, wanted = () => true } of channels()) sent.push(...(await deliver(due.filter(wanted).map((alert) => onChannel(prefix, alert)), notify, log, at, REMIND_AFTER_MS)));
    return sent;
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
