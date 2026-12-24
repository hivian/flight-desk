// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, Instrument } from '../../../shared/schemas.ts';
import { IndicatorCatalog } from './IndicatorCatalog.tsx';
import { PeriodPicker } from './PeriodPicker.tsx';
import { SymbolSearch } from './SymbolSearch.tsx';

const instrument = (symbol: string, name: string): Instrument => ({ symbol, name, currency: 'EUR', exchange: 'SBF', minTick: 0.01, tickBands: [], quotes: 'realtime', isin: null });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('top bar views', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('finds a followed stock at once, the ones held first, a new one at the broker, and adds it to the list before opening it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('q=AI') ? json([{ symbol: 'AIRX', name: 'Air Example', currency: 'EUR', exchange: 'SBF' }]) : json([]))));
    const onPick = vi.fn();
    const onAddToList = vi.fn(async () => undefined);
    const account = { baseCurrency: 'EUR', fxToBase: { EUR: 1, USD: 0.92, HKD: 0.11 }, positions: [{ symbol: 'AIR', currency: 'EUR', qty: 30, avgCost: 150, marketPrice: 152, tracked: true }] } as unknown as Account;
    render(
      <SymbolSearch open initialQuery="" mode="open" listName="Liste principale" current="TTE" instruments={[instrument('TTE', 'TotalEnergies'), instrument('AIR', 'Airbus')]} account={account} onPick={onPick} onAddToList={onAddToList} onClose={() => undefined} />,
    );
    fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'ai' } });
    const list = screen.getByRole('listbox', { hidden: true });
    // AIR held, first; AIRX found at the broker, after.
    await waitFor(() => expect(within(list).getAllByRole('option', { hidden: true }).map((o) => o.textContent)).toEqual([expect.stringMatching(/^AIRAirbus/), expect.stringMatching(/^AIRXAir Example/)]));
    fireEvent.click(within(list).getAllByRole('option', { hidden: true })[1]!);
    await waitFor(() => expect(onAddToList).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'AIRX', exchange: 'SBF' })));
    expect(onPick).toHaveBeenCalledWith('AIRX');
  });

  it('says why the broker search failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Recherche impossible : IBKR ne répond pas' }, 503)));
    render(<SymbolSearch open initialQuery="zz" mode="add" listName="Indices" current="AIR" instruments={[]} account={null} onPick={() => undefined} onAddToList={async () => undefined} onClose={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'Ajouter à Indices', hidden: true })).toBeTruthy();
    await screen.findByText(/IBKR ne répond pas/);
  });

  it('lists the indicators by family, finds one by name, adds it, and opens or removes one already on the chart', () => {
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    const onSettings = vi.fn();
    render(<IndicatorCatalog open settings={[{ name: 'RSI', params: [14, 14], colors: [], width: 1.5, visible: true }] as never} onAdd={onAdd} onRemove={onRemove} onSettings={onSettings} onClose={() => undefined} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Chercher un indicateur', hidden: true }), { target: { value: 'yield' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter', hidden: true }));
    expect(onAdd).toHaveBeenCalledWith('FCFY');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Chercher un indicateur', hidden: true }), { target: { value: 'rsi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Réglages', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Retirer', hidden: true }));
    expect(onSettings).toHaveBeenCalledWith('RSI');
    expect(onRemove).toHaveBeenCalledWith('RSI');
  });

  it('finds an indicator typed without its accents, and lists no tool', () => {
    render(<IndicatorCatalog open settings={[]} onAdd={() => undefined} onRemove={() => undefined} onSettings={() => undefined} onClose={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Outils', hidden: true })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Chercher un indicateur', hidden: true }), { target: { value: 'moyenne' } });
    expect(screen.getAllByRole('button', { name: 'Ajouter', hidden: true }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Règle')).toBeNull();
  });

  it('shows an interval of the trader’s own, refuses one no bar can have, lists it among the others and pins it, one of the desk’s typed there too', () => {
    const onChange = vi.fn();
    const onFavorites = vi.fn();
    HTMLElement.prototype.hidePopover = vi.fn();
    render(<PeriodPicker period="45m" favorites={['1h', '45m', '3D']} onChange={onChange} onFavorites={onFavorites} />);
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['45m', '1h', '3J']);
    expect(within(screen.getByRole('group', { name: 'Minutes', hidden: true })).getAllByRole('button', { name: /^\d+ minutes?$/, hidden: true }).at(-1)!.textContent).toBe('45 minutes');
    const choose = (typed: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Autre…', hidden: true }));
      const field = screen.getByRole('textbox', { name: 'Unité de temps' });
      fireEvent.change(field, { target: { value: typed } });
      fireEvent.submit(field.closest('form')!);
    };
    choose('30h');
    expect(screen.getByText('Unité de temps non valable')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    choose('6h');
    expect(onChange).toHaveBeenCalledWith('6h');
    expect(screen.queryByRole('textbox', { name: 'Unité de temps' })).toBeNull();
    expect(onFavorites).toHaveBeenCalledExactlyOnceWith(['45m', '1h', '6h', '3D']);
    choose('2h');
    expect(onChange).toHaveBeenLastCalledWith('2h');
    expect(onFavorites).toHaveBeenLastCalledWith(['45m', '1h', '2h', '3D']);
    // Pinned already: shown, and kept pinned.
    choose('1h');
    expect(onChange).toHaveBeenLastCalledWith('1h');
    expect(onFavorites).toHaveBeenCalledTimes(2);
  });

  it('carries the unit on the menu’s own button where one alone fits, every other in the menu', () => {
    const onChange = vi.fn();
    HTMLElement.prototype.hidePopover = vi.fn();
    render(<PeriodPicker period="4h" favorites={['1h', '1D']} onChange={onChange} onFavorites={vi.fn()} fits={1} />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.getByRole('button', { name: 'Unité de temps : 4 heures' }).textContent).toBe('4h');
    fireEvent.click(screen.getByRole('button', { name: '1 jour', hidden: true }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('1D');
  });

  it('removes an interval of the trader’s own from the list, never one of the desk’s, and leaves it when it is on screen', () => {
    const onChange = vi.fn();
    const onFavorites = vi.fn();
    render(<PeriodPicker period="5D" favorites={['1h', '45m', '5D']} onChange={onChange} onFavorites={onFavorites} />);
    const removals = () => screen.getAllByRole('button', { name: /^Retirer .* de la liste$/, hidden: true });
    expect(removals().map((each) => each.getAttribute('aria-label'))).toEqual(['Retirer 45 minutes de la liste', 'Retirer 5 jours de la liste']);
    fireEvent.click(removals()[0]!);
    expect(onFavorites).toHaveBeenLastCalledWith(['1h', '5D']);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(removals()[1]!);
    expect(onFavorites).toHaveBeenLastCalledWith(['1h', '45m']);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('1D');
  });
});
