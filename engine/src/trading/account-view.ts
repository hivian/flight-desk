import type { Account, ObservationWindow } from '../../../shared/schemas.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { parisDay, parisTime } from '../../../shared/time.ts';
import type { DecisionStore } from './decision-store.ts';

// Midnight of the Paris day `now` falls in: the desk's trading day.
export const startOfParisDay = (now: number): number => parisTime(parisDay(now));

type ViewSources = { gateway: BrokerGateway; store: DecisionStore; observing?: () => ObservationWindow | null; dayRealized?: (dayStart: number) => number };

export function accountView({ gateway, store, observing, dayRealized }: ViewSources, now: number): Account {
  const account = gateway.account();
  const dayStart = startOfParisDay(now);
  return {
    ...account,
    ...(dayRealized ? { dayRealized: dayRealized(dayStart) } : {}),
    tradesToday: store.submittedSince(dayStart),
    observation: observing?.() ?? null,
  };
}
