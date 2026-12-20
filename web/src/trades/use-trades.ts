import { useEffect, useState } from 'react';
import { type TradeSummary } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { errorText, getJson } from '../api.ts';
import { t } from '../../../shared/i18n.ts';

const REFRESH_MS = 15_000;

export function useTrades() {
  const [trades, setTrades] = useState<TradeSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      getJson<TradeSummary[]>(API.trades).then(
        (loaded) => {
          if (cancelled) return;
          setTrades(loaded);
          setError(null);
        },
        (failure: unknown) => !cancelled && setError(t('Trades non chargés : {error}', { error: errorText(failure) })),
      );
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [generation]);
  return {
    trades,
    error,
    reload: () => setGeneration((current) => current + 1),
    // A trade changed on this page, shown at once, before the next reading.
    update: (trade: TradeSummary) => setTrades((current) => current && current.map((each) => (each.id === trade.id ? trade : each))),
  };
}
