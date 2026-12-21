import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { atBroker } from '../../../shared/copy.ts';
import { t } from '../../../shared/i18n.ts';
import { deleteJson, errorText, patchJson, postJson } from '../api.ts';

// How long the outcome of an action stays on the chart.
const OUTCOME_MS = 6_000;
export type Outcome = { ok: boolean; text: string };

// What the chart does to the desk's orders at the broker (IBKR, or the Simulation when `simulated`), each told by one
// line on the chart for a while: a price confirmed after a drag, an order cancelled, two merged, the position closed.
export function useOrderActions(symbol: string, onOrderSettled: (orderId: string) => void, simulated = false) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useEffect(() => {
    if (!outcome) return;
    const gone = setTimeout(() => setOutcome(null), OUTCOME_MS);
    return () => clearTimeout(gone);
  }, [outcome]);
  const act = (call: Promise<unknown>, done: string, then?: () => void) =>
    void call.then(
      () => {
        then?.();
        setOutcome({ ok: true, text: done });
      },
      (failure: unknown) => setOutcome({ ok: false, text: errorText(failure) }),
    );
  const orderPath = (orderId: string) => `${API.orders}/${encodeURIComponent(orderId)}`;
  return {
    outcome,
    setOutcome,
    confirmPrice: (orderId: string, price: number) => act(patchJson(orderPath(orderId), { price }), t('Ordre déplacé {where}.', { where: atBroker(simulated) }), () => onOrderSettled(orderId)),
    cancel: (orderId: string) => act(deleteJson(orderPath(orderId)), t('Ordre supprimé {where}.', { where: atBroker(simulated) }), () => onOrderSettled(orderId)),
    merge: (fromId: string, intoId: string, qty: number) => act(postJson(`${orderPath(fromId)}/merge`, { into: intoId }), t('Ordres fusionnés : {qty} actions.', { qty })),
    closePosition: () => act(postJson(`${API.positions}/${encodeURIComponent(symbol)}/close`, {}), t('Position {symbol} clôturée au marché.', { symbol })),
  };
}
