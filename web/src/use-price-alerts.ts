import { useCallback, useEffect, useState } from 'react';
import { API } from '../../shared/api.ts';
import type { PriceAlert } from '../../shared/schemas.ts';
import { deleteJson, getJson, patchJson, postJson } from './api.ts';

// The price alerts waiting, every stock's, read again after each change and when one is reached. A change shows at
// once, before the engine answers: a line dragged then double-clicked opens on its new price. A change refused throws,
// for the page to say why, and the alerts are read again as the engine keeps them.
export function usePriceAlerts() {
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);
  const reload = useCallback(() => getJson<PriceAlert[]>(API.priceAlerts).then(setAlerts, () => undefined), []);
  useEffect(() => void reload(), [reload]);
  const changed = (request: Promise<unknown>) => request.finally(reload);
  return {
    alerts,
    reload,
    add: (symbol: string, price: number, lastPrice: number) => changed(postJson(API.priceAlerts, { symbol, price, lastPrice })),
    // Without its settings, the alert keeps its own.
    change: (id: string, price: number, lastPrice: number, settings?: { note: string; repeat: boolean }) => {
      const set = settings && { note: settings.note.trim() || null, repeat: settings.repeat };
      setAlerts((current) => current.map((a) => (a.id === id ? { ...a, price, ...set } : a)));
      return changed(patchJson(`${API.priceAlerts}/${id}`, { price, lastPrice, ...settings }));
    },
    remove: (id: string) => {
      setAlerts((current) => current.filter((a) => a.id !== id));
      return changed(deleteJson(`${API.priceAlerts}/${id}`));
    },
  };
}
