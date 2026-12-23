// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instrument, OpenPosition, Quote, Watchlist } from '../../../shared/schemas.ts';
import type { Watchlists } from './use-watchlists.ts';
import { WatchlistPanel } from './WatchlistPanel.tsx';

const stock = (symbol: string, name: string): Instrument => ({ symbol, name, currency: 'USD', exchange: 'NASDAQ', minTick: 0.01, tickBands: [], quotes: 'realtime', isin: null }) as unknown as Instrument;
const quote = (symbol: string, last: number, previousClose: number | null): Quote => ({ symbol, last, previousClose, at: 0, session: 'regular' }) as unknown as Quote;
const row = (symbol: string) => ({ kind: 'symbol' as const, symbol });
const list = (id: string, name: string, rows: Watchlist['rows']): Watchlist => ({ id, name, rows, symbols: rows.flatMap((r) => (r.kind === 'section' ? [] : [r.symbol])) }) as Watchlist;
const MAIN = list('w0', 'Principale', [row('AAPL'), { kind: 'section', id: 's1', title: 'Puces' }, row('NVDA'), row('AMD')]);
const SECOND = list('w1', 'Swing', [row('MSFT')]);
const INSTRUMENTS = [stock('AAPL', 'Apple'), stock('NVDA', 'Nvidia'), stock('AMD', 'AMD Inc.'), stock('MSFT', 'Microsoft')];
const HELD = [{ symbol: 'NVDA', currency: 'USD', qty: 10, avgCost: 100, marketPrice: 110, tracked: true }] as unknown as OpenPosition[];

// The lists as the page holds them, each change kept in the order it is asked.
const asked: unknown[][] = [];
const answered = { watchlists: [MAIN, SECOND, list('w2', 'Europe', [])], instruments: [] };
let refuse: Error | null = null;
const lists = () => {
  const act = (name: string) => (...args: unknown[]) => (asked.push([name, ...args]), refuse ? Promise.reject(refuse) : Promise.resolve(answered));
  return {
    watchlists: [MAIN, SECOND], error: null,
    ...Object.fromEntries(['create', 'rename', 'remove', 'follow', 'add', 'removeItem', 'reorder', 'addSection', 'renameSection', 'removeSection'].map((name) => [name, act(name)])),
  } as unknown as Watchlists;
};
const show = (props: Partial<Parameters<typeof WatchlistPanel>[0]> = {}) => {
  const on = { onActive: vi.fn(), onPick: vi.fn(), onAdd: vi.fn() };
  const quotes = { AAPL: quote('AAPL', 198, 200), NVDA: quote('NVDA', 110, 100) };
  render(<WatchlistPanel lists={lists()} activeId={null} instruments={INSTRUMENTS} quotes={quotes} positions={HELD} current="AAPL" {...on} {...props} />);
  return on;
};
const text = (node: HTMLElement) => node.textContent!.replace(/\s/g, ' ');
const menu = (name: string | RegExp, role = 'menuitem') => fireEvent.click(screen.getByRole(role, { name, hidden: true }));
const named = (value: string, submit: string) => {
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value } });
  return act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: submit })));
};

beforeEach(() => {
  asked.length = 0;
  refuse = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the watchlists’ column', () => {
  it('opens the main list on the positions, each with its gain, not told again further down; a stock without a price says none', () => {
    const { onPick } = show();
    const held = within(screen.getByRole('list', { name: 'Positions en cours' }));
    expect(text(held.getByRole('button', { name: /NVDA/ }))).toMatch(/NVDA\+10\+10 %Nvidia110,00\+10,00\+10 %/);
    // A position leaves on its close, never by hand.
    expect(held.queryByRole('button', { name: /Retirer/ })).toBeNull();
    const rest = within(screen.getByRole('list', { name: 'Valeurs de Principale' }));
    expect(rest.queryByText('NVDA')).toBeNull();
    expect(text(rest.getByRole('button', { name: /^AAPL|Apple/ }))).toMatch(/198,00-2,00-1 %$/);
    expect(text(rest.getByRole('button', { name: /AMD Inc/ }))).toMatch(/(—|–|-){3}$/);
    fireEvent.click(rest.getByRole('button', { name: /AMD Inc/ }));
    expect(onPick).toHaveBeenCalledWith('AMD');
  });

  it('moves a row by dragging, takes off a stock or a section, renames a section', async () => {
    show({ positions: [] });
    const rows = () => within(screen.getByRole('list', { name: 'Valeurs de Principale' })).getAllByRole('listitem');
    const [apple, , , amd] = rows();
    fireEvent.dragStart(amd!);
    fireEvent.dragOver(apple!);
    fireEvent.drop(apple!);
    fireEvent.dragEnd(amd!);
    expect(asked).toHaveLength(1);
    const [name, id, keys] = asked[0] as [string, string, string[]];
    expect([name, id]).toEqual(['reorder', 'w0']);
    // The whole order sent, the dragged one in the place of the one it was dropped on.
    expect(keys).toEqual(['AMD', 'AAPL', expect.stringContaining('s1'), 'NVDA']);
    // Dropped where it was: nothing asked.
    fireEvent.dragStart(apple!);
    fireEvent.drop(apple!);
    fireEvent.dragEnd(apple!);
    expect(asked).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retirer AMD de Principale' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retirer la section Puces' }));
    fireEvent.doubleClick(screen.getByTitle('Double-clic pour renommer la section'));
    await named('Semi-conducteurs', 'Renommer');
    expect(asked.slice(1)).toEqual([['removeItem', 'w0', 'AMD'], ['removeSection', 'w0', 's1'], ['renameSection', 'w0', 's1', 'Semi-conducteurs']]);
  });

  it('changes list, creates one and opens it, renames it, adds a section, and removes it only once confirmed', async () => {
    const { onActive, onAdd } = show();
    menu(/^Swing/, 'menuitemradio');
    expect(onActive).toHaveBeenLastCalledWith('w1');
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    menu('Nouvelle watchlist');
    await named('Europe', 'Créer');
    expect(onActive).toHaveBeenLastCalledWith('w2');
    menu('Renommer la watchlist');
    await named('Longs', 'Renommer');
    menu('Ajouter une section');
    await named('Énergie', 'Ajouter');
    menu('Supprimer la watchlist');
    fireEvent.click(screen.getByRole('button', { name: 'Garder' }));
    expect(asked).toEqual([['create', 'Europe'], ['rename', 'w0', 'Longs'], ['addSection', 'w0', 'Énergie']]);
    menu('Supprimer la watchlist');
    expect(screen.getByText('Supprimer « Principale » et ses 3 valeurs ? Les valeurs restent dans tes autres watchlists.')).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Supprimer' })));
    expect(asked.at(-1)).toEqual(['remove', 'w0']);
    // The list open is gone: the next one opens.
    expect(onActive).toHaveBeenLastCalledWith('w1');
  });

  it('scans a market, follows a stock before its chart, adds one to the list, and says what fails', async () => {
    const scans: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        scans.push(new URL(url, 'http://desk').search);
        if (url.includes('XETRA')) return new Response(JSON.stringify({ error: 'Scanner indisponible.' }), { status: 502 });
        const rows = url.includes('PARIS') ? [] : [{ rank: 1, symbol: 'TSLA', name: 'Tesla', exchange: 'NASDAQ', currency: 'USD' }, { rank: 2, symbol: 'AAPL', name: 'Apple', exchange: 'NASDAQ', currency: 'USD' }];
        return new Response(JSON.stringify(rows), { status: 200 });
      }),
    );
    const { onPick } = show();
    menu(/^Scanner/, 'menuitemradio');
    const found = within(await screen.findByRole('list', { name: 'Résultats du scan' }));
    // In the list already: a tick, no button.
    expect(found.queryByRole('button', { name: 'Ajouter AAPL à Principale' })).toBeNull();
    fireEvent.click(found.getByRole('button', { name: 'Ajouter TSLA à Principale' }));
    await act(async () => void fireEvent.click(found.getByTitle('Ouvrir le graphique de TSLA')));
    expect(asked.map(([name]) => name)).toEqual(['add', 'follow']);
    expect(onPick).toHaveBeenLastCalledWith('TSLA');
    // Followed already: its chart at once.
    await act(async () => void fireEvent.click(found.getByTitle('Ouvrir le graphique de AAPL')));
    expect(asked).toHaveLength(2);
    expect(onPick).toHaveBeenLastCalledWith('AAPL');
    refuse = new Error('coupé');
    onPick.mockClear();
    await act(async () => void fireEvent.click(found.getByTitle('Ouvrir le graphique de TSLA')));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(onPick).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('combobox', { name: 'Marché' }), { target: { value: 'PARIS' } });
    await screen.findByText('Aucune valeur pour ce scan.');
    fireEvent.change(screen.getByRole('combobox', { name: 'Scan' }), { target: { value: 'MOST_ACTIVE' } });
    await waitFor(() => expect(scans.at(-1)).toBe('?scan=MOST_ACTIVE&market=PARIS'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Marché' }), { target: { value: 'XETRA' } });
    await screen.findByText('Scanner indisponible.');
  });
});
