import { useEffect, useState } from 'react';
import { type Instrument, type Quote, type SymbolMatch, type WatchlistsState } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { deleteJson, errorText, getJson, patchJson, postJson, putJson, listen } from '../api.ts';
import { t } from '../../../shared/i18n.ts';

const listUrl = (id: string) => `${API.watchlists}/${encodeURIComponent(id)}`;
const itemsUrl = (id: string) => `${listUrl(id)}/items`;
const sectionsUrl = (id: string) => `${listUrl(id)}/sections`;

// The lists live in the engine; every change answers with the lists and the stocks followed now.
export function useWatchlists(onInstruments: (instruments: Instrument[]) => void) {
  const [state, setState] = useState<WatchlistsState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = (request: Promise<WatchlistsState>) =>
    request.then(
      (next) => {
        setState(next);
        onInstruments(next.instruments);
        setError(null);
        return next;
      },
      (failure: unknown) => {
        setError(errorText(failure));
        throw failure;
      },
    );

  useEffect(() => {
    getJson<WatchlistsState>(API.watchlists).then(setState, (failure: unknown) => setError(t('Watchlists non chargées : {error}', { error: errorText(failure) })));
  }, []);

  return {
    watchlists: state?.watchlists ?? null,
    error,
    create: (name: string) => apply(postJson(API.watchlists, { name })),
    rename: (id: string, name: string) => apply(patchJson(listUrl(id), { name })),
    remove: (id: string) => apply(deleteJson(listUrl(id))),
    // A stock the scanner found, followed for its chart without joining a list.
    follow: (symbol: string) => apply(postJson(`${API.scanner}/follow`, { symbol })),
    add: (id: string, stock: Pick<SymbolMatch, 'symbol' | 'currency' | 'exchange'>) =>
      apply(postJson(itemsUrl(id), { symbol: stock.symbol, currency: stock.currency, exchange: stock.exchange })),
    removeItem: (id: string, symbol: string) => apply(deleteJson(`${itemsUrl(id)}/${encodeURIComponent(symbol)}`)),
    // Rows named as rowKey() names them.
    reorder: (id: string, rows: string[]) => apply(putJson(itemsUrl(id), { rows })),
    addSection: (id: string, title: string) => apply(postJson(sectionsUrl(id), { title })),
    renameSection: (id: string, section: string, title: string) => apply(patchJson(`${sectionsUrl(id)}/${encodeURIComponent(section)}`, { title })),
    removeSection: (id: string, section: string) => apply(deleteJson(`${sectionsUrl(id)}/${encodeURIComponent(section)}`)),
  };
}
export type Watchlists = ReturnType<typeof useWatchlists>;

// Last price and previous close of every followed stock, kept up to date by the engine's stream.
export function useQuotes(): Readonly<Record<string, Quote>> {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  useEffect(
    () =>
      listen<Quote[]>(STREAM_EVENT.quotes, (changed) =>
        setQuotes((current) => ({ ...current, ...Object.fromEntries(changed.map((q) => [q.symbol, q])) })),
      ),
    [],
  );
  return quotes;
}
