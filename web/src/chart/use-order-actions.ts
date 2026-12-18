import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { deleteJson, errorText, patchJson, postJson } from '../api.ts';

// How long the outcome of an action stays on the chart.
const OUTCOME_MS = 6_000;
export type Outcome = { ok: boolean; text: string };

// What the chart does to the desk's orders at IBKR, each told by one line on the chart for a while: a price confirmed
// after a drag, an order cancelled, two merged, the position closed.
export function useOrderActions(symbol: string, onOrderSettled: (orderId: string) => void) {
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
    confirmPrice: (orderId: string, price: number) => act(patchJson(orderPath(orderId), { price }), 'Ordre déplacé chez IBKR.', () => onOrderSettled(orderId)),
    cancel: (orderId: string) => act(deleteJson(orderPath(orderId)), 'Ordre supprimé chez IBKR.', () => onOrderSettled(orderId)),
    merge: (fromId: string, intoId: string, qty: number) => act(postJson(`${orderPath(fromId)}/merge`, { into: intoId }), `Ordres fusionnés : ${qty} actions.`),
    closePosition: () => act(postJson(`${API.positions}/${encodeURIComponent(symbol)}/close`, {}), `Position ${symbol} clôturée au marché.`),
  };
}
