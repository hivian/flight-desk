import type { Account, ObservationWindow } from '../../../shared/schemas.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { deskDay, deskTime } from '../../../shared/time.ts';
import type { DecisionStore } from './decision-store.ts';

// Midnight of the day `now` falls in, in the desk's zone: its trading day.
const startOfDeskDay = (now: number): number => deskTime(deskDay(now));

type ViewSources = { gateway: BrokerGateway; store: DecisionStore; observing?: () => ObservationWindow | null; dayRealized?: (dayStart: number) => number };

export function accountView({ gateway, store, observing, dayRealized }: ViewSources, now: number): Account {
  const account = gateway.account();
  const dayStart = startOfDeskDay(now);
  return {
    ...account,
    ...(dayRealized ? { dayRealized: dayRealized(dayStart) } : {}),
    tradesToday: store.submittedSince(dayStart),
    observation: observing?.() ?? null,
  };
}
