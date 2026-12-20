import type { Account, BrokerAccount, ObservationWindow } from '../../../shared/schemas.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { deskDay, deskTime } from '../../../shared/time.ts';
import type { DecisionStore } from './decision-store.ts';

// `dayPnl`: the day's P&L from the desk's midnight (createDayPnl); without it, IBKR's daily as the broker sends it.
type ViewSources = {
  gateway: BrokerGateway;
  store: DecisionStore;
  observing?: () => ObservationWindow | null;
  dayRealized?: (dayStart: number) => number;
  dayPnl?: (account: BrokerAccount, day: string) => number;
};

export function accountView({ gateway, store, observing, dayRealized, dayPnl }: ViewSources, now: number): Account {
  const account = gateway.account();
  // The day `now` falls in, in the desk's zone, and its midnight: its trading day.
  const day = deskDay(now);
  const dayStart = deskTime(day);
  return {
    ...account,
    ...(dayPnl ? { dayPnl: dayPnl(account, day) } : {}),
    ...(dayRealized ? { dayRealized: dayRealized(dayStart) } : {}),
    tradesToday: store.submittedSince(dayStart),
    observation: observing?.() ?? null,
  };
}
