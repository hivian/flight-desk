// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, Instrument, OrderType, WorkingOrder } from '../../../shared/schemas.ts';
import { DEFAULT_LIMIT_CONFIG, NO_RISK, sizePlan, tickRule } from '../../../shared/risk.ts';
import { PendingOrders } from './PendingOrders.tsx';
import { SimpleOrder } from './SimpleOrder.tsx';
import { SetupChoice, PlanSection, SizeSection } from './TicketSections.tsx';
import type { OrderSubmission } from './use-order-submission.ts';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
const AIR = { symbol: 'AIR', name: 'Airbus', currency: 'EUR', exchange: 'SBF', minTick: 0.02, tickBands: [], quotes: 'realtime', isin: null } as Instrument;
const BTC = { symbol: 'BTC.USD', name: 'Bitcoin', currency: 'USD', exchange: 'ZEROHASH', minTick: 0.25, tickBands: [], quotes: 'realtime', isin: null } as Instrument;
const account = (held: number, orders: WorkingOrder[] = []) =>
  ({
    mode: 'paper', simulated: false, connected: true, baseCurrency: 'EUR', nav: 100_000, fxToBase: { EUR: 1, USD: 0.92, HKD: 0.11 },
    positions: held === 0 ? [] : [{ symbol: 'AIR', currency: 'EUR', qty: held, avgCost: 150, marketPrice: 152, tracked: true }], orders,
  }) as unknown as Account;
const submission = (): OrderSubmission & { send: ReturnType<typeof vi.fn> } =>
  ({ status: { kind: 'idle' }, busy: false, send: vi.fn(async () => true), resend: vi.fn(), abandon: vi.fn(), dismiss: vi.fn() }) as never;

describe('ticket views', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const simple = (props: Partial<Parameters<typeof SimpleOrder>[0]>) => {
    const base = {
      instrument: AIR, account: account(30), limitConfig: DEFAULT_LIMIT_CONFIG, lastPrice: 152, tickOf, side: 'SHORT' as const, onSideChange: vi.fn(), orderType: 'STP' as const, onOrderTypeChange: vi.fn(),
      price: 149, onPriceChange: vi.fn(), legs: { stop: null, target: null }, onLegChange: vi.fn(), submission: submission(), onConfirmed: vi.fn(),
    };
    const all = { ...base, ...props };
    render(<SimpleOrder {...all} />);
    return all;
  };

  it('sizes by a preset or a notch of the bar, stands the bar at the risk of the shares typed, and warns past 2 %', () => {
    // 5 € a share at risk, on 50 000 €: 100 shares make 1 %.
    const plan = { side: 'LONG' as const, entry: 100, stop: 95, target: 110 };
    function Size() {
      const [size, setSize] = useState<{ riskPct: number; shares?: number }>({ riskPct: NO_RISK });
      const sizing = { nav: 50_000, fxToBase: 1, ...size };
      return <SizeSection sizing={sizing} exposure={sizePlan(plan, sizing)} currency="EUR" onRiskPctChange={(riskPct) => setSize({ riskPct })} onSharesChange={(shares) => setSize({ ...size, shares })} />;
    }
    render(<Size />);
    const bar = screen.getByRole<HTMLInputElement>('slider', { name: 'Risque' });
    const shares = screen.getByLabelText<HTMLInputElement>('Quantité');
    const checked = () => screen.queryAllByRole('radio', { checked: true }).map((radio) => radio.textContent);
    const now = () => [bar.getAttribute('aria-valuetext'), shares.value, ...checked()].map((shown) => String(shown).replace(/\s/g, ' '));
    const place = () => Number(bar.valueAsNumber.toFixed(1));
    const move = (to: number) => fireEvent.change(bar, { target: { value: String(to) } });
    const type = (value: string) => fireEvent.change(shares, { target: { value } });
    const warned = () => screen.queryByText(/^Plus de 2.% du capital risqué sur un seul trade\.$/) !== null;
    expect([place(), ...now()]).toEqual([0, '0 %', '']);
    // Up to 2 % on its first half, by a quarter of a percent; past it by half a percent, ever faster to the whole capital.
    move(36);
    expect([place(), ...now()]).toEqual([37.5, '1,5 %', '150']);
    move(32);
    expect([place(), ...now()]).toEqual([31.3, '1,25 %', '125']);
    move(12);
    expect([place(), ...now()]).toEqual([12.5, '0,5 %', '50', '0,5 %']);
    move(50);
    expect([...now(), warned()]).toEqual(['2 %', '200', false]);
    move(56);
    expect([place(), ...now(), warned()]).toEqual([57.8, '2,5 %', '250', true]);
    move(75);
    expect([...now(), warned()]).toEqual(['7,5 %', '750', true]);
    move(100);
    expect(now()).toEqual(['100 %', '10 000']);
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(now()).toEqual(['100 %', '10 000']);
    fireEvent.click(screen.getByRole('radio', { name: /^0,25/ }));
    expect([place(), ...now(), warned()]).toEqual([6.3, '0,25 %', '25', '0,25 %', false]);

    // Typed: the bar follows at once, no Enter needed, between two notches.
    type('37');
    expect([place(), ...now()]).toEqual([9.3, '0,37 %', '37']);
    // Not a whole number: the last one stands, back in the field on leaving it.
    type('12,5');
    expect(now()).toEqual(['0,37 %', '12,5']);
    fireEvent.blur(shares);
    expect(now()).toEqual(['0,37 %', '37']);
    // The arrows go to the next notch on their side, and the field still in use shows the shares it makes.
    type('38');
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(now()).toEqual(['0,25 %', '25', '0,25 %']);
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(now()).toEqual(['0 %', '']);
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(now()).toEqual(['0 %', '']);
    type('38');
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(now()).toEqual(['0,5 %', '50', '0,5 %']);
    // Held, the thumb follows the hand between two notches, and settles on the one taken once let go, wherever that is.
    fireEvent.pointerDown(bar);
    move(34);
    expect([place(), ...now()]).toEqual([34, '1,25 %', '125']);
    fireEvent.pointerUp(document.body);
    expect([place(), ...now()]).toEqual([31.3, '1,25 %', '125']);
    // More than the capital: the bar stands at its end, the figure says the risk.
    type('12000');
    expect([place(), ...now(), warned()]).toEqual([100, '120 %', '12000', true]);
  });

  it('sends a stop against the position held at the click, without summary, its whole quantity by default', async () => {
    const { submission: sent, onConfirmed } = simple({});
    expect(screen.getByText('Ferme 30 des 30 actions de ta position.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Vendre 30 AIR/ }));
    await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sent.send).mock.calls[0]![0]).toMatchObject({ kind: 'simple', mode: 'paper', symbol: 'AIR', action: 'SELL', orderType: 'STP', price: 149, qty: 30, stop: null, target: null });
    expect(onConfirmed).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: "Confirmation de l'ordre" })?.hasAttribute('open') ?? false).toBe(false);
  });

  it('keeps a stop alone to its price, its kind and its shares, and sends nothing ticked on the order before it', async () => {
    const MSFT = { ...AIR, symbol: 'MSFT', currency: 'USD', exchange: 'NASDAQ' } as Instrument;
    const holding = { ...account(30), positions: [{ symbol: 'MSFT', currency: 'USD', qty: 30, avgCost: 150, marketPrice: 152, tracked: true }] } as unknown as Account;
    const sent = submission();
    function Window({ stopAlone }: { stopAlone: boolean }) {
      const [orderType, setOrderType] = useState<OrderType>('STP');
      return (
        <SimpleOrder
          instrument={MSFT} account={holding} limitConfig={DEFAULT_LIMIT_CONFIG} lastPrice={152} tickOf={tickOf} side="SHORT" onSideChange={vi.fn()} orderType={orderType} onOrderTypeChange={setOrderType}
          price={149} onPriceChange={vi.fn()} legs={{ stop: null, target: null }} onLegChange={vi.fn()} submission={sent} onConfirmed={vi.fn()} stopAlone={stopAlone} working={stopAlone && <p>En attente</p>}
        />
      );
    }
    const { rerender } = render(<Window stopAlone={false} />);
    const pick = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Stop suiveur/ }));
    pick('Stop limite');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hors séance' }));
    pick('Stop');

    rerender(<Window stopAlone />);
    const kinds = () => screen.getAllByRole('radio').map((radio) => radio.textContent);
    const fields = () => screen.getAllByRole('textbox').map((field) => (field as HTMLInputElement).labels![0]!.textContent);
    expect([kinds(), fields(), screen.queryAllByRole('checkbox')]).toEqual([['Stop', 'Stop limite'], ['Prix', 'Actions'], []]);
    expect(screen.getByText('En attente')).toBeTruthy();
    const leave = async () => {
      vi.mocked(sent.send).mockClear();
      fireEvent.click(screen.getByRole('button', { name: /^Vendre 30 MSFT/ }));
      await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
      return vi.mocked(sent.send).mock.calls[0]![0];
    };
    const stop = await leave();
    expect(stop).toMatchObject({ orderType: 'STP', action: 'SELL', price: 149, qty: 30, outsideRth: false });
    expect(stop).not.toHaveProperty('trail');
    pick('Stop limite');
    expect(fields()).toEqual(['Prix', 'Limite', 'Actions']);
    expect(await leave()).toMatchObject({ orderType: 'STPLMT', price: 149, limitPrice: 148.26, outsideRth: false });
    // More shares than held: held back, and never offered a stop and a target of its own.
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '40' } });
    expect(screen.getByRole('status').textContent).toBe('Ta position n’est que de 30 actions.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Vendre/ }).disabled).toBe(true);
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('says in a few words what a stop alone loses or keeps, on the shares it takes', () => {
    const said = (props: Partial<Parameters<typeof SimpleOrder>[0]>, shares = '30') => {
      simple({ stopAlone: true, ...props });
      fireEvent.change(screen.getByLabelText('Actions'), { target: { value: shares } });
      const line = screen.getByRole('status').textContent!.replace(/\s/g, ' ');
      cleanup();
      return line;
    };
    // Bought at 150.
    expect(said({ price: 149 })).toBe('Perte au stop : 30 €');
    expect(said({ price: 151 }, '10')).toBe('Gain au stop : 10 €');
    // Sold short at 150, bought back higher.
    expect(said({ account: account(-30), side: 'LONG', price: 155 })).toBe('Perte au stop : 150 €');
    // What the position cost not known: no figure rather than a wrong one.
    const { positions, ...rest } = account(30);
    expect(said({ account: { ...rest, positions: positions.map((each) => ({ ...each, avgCost: Number.NaN })) } })).toBe('');
  });

  it('asks for the summary before an order that opens a position, and shows what its stop and target commit', async () => {
    const { submission: sent } = simple({ account: account(0), side: 'LONG', orderType: 'LMT', price: 150, legs: { stop: 147, target: 160 } });
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '20' } });
    expect(screen.getByText('Ouvre une position, stop à 147,00, objectif à 160,00.')).toBeTruthy();
    expect(screen.getByText('Risque au stop').nextSibling!.textContent!.replace(/\s/g, ' ')).toMatch(/60 €/);
    fireEvent.click(screen.getByRole('button', { name: /^Acheter 20 AIR/ }));
    expect(sent.send).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: "Confirmation de l'ordre", hidden: true }).hasAttribute('open')).toBe(true);
  });

  it('starts a stop limit’s limit half a percent past its stop, takes the one typed, and an Escape puts a price back', async () => {
    const { submission: sent, onPriceChange } = simple({ orderType: 'STPLMT', price: 149 });
    const limit = screen.getByLabelText<HTMLInputElement>('Limite');
    // 149 less 0,5 %, 148,255, on the stock's tick of 0,02.
    expect(limit.value).toBe('148,26');
    fireEvent.focus(limit);
    fireEvent.change(limit, { target: { value: '148,015' } });
    fireEvent.blur(limit);
    expect(limit.value).toBe('148,02');

    const price = screen.getByLabelText<HTMLInputElement>('Prix');
    fireEvent.focus(price);
    fireEvent.change(price, { target: { value: '1490' } });
    expect(onPriceChange).toHaveBeenLastCalledWith(1490);
    fireEvent.keyDown(price, { key: 'Escape' });
    expect(onPriceChange).toHaveBeenLastCalledWith(149);
    expect(price.value).toBe('149,00');
    // Letters are no price: nothing changes.
    fireEvent.change(price, { target: { value: 'abc' } });
    expect(onPriceChange).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: /^Vendre 30 AIR/ }));
    await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sent.send).mock.calls[0]![0]).toMatchObject({ orderType: 'STPLMT', price: 149, limitPrice: 148.02, qty: 30 });
  });

  it('places a stop and a target where they are ticked, on the side of the order, and takes them off with it', () => {
    const { onLegChange } = simple({ account: account(0), side: 'SHORT', orderType: 'LMT', price: 150, legs: { stop: null, target: 144 } });
    // A short: its stop 2 % above the price, its target ticked off.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Stop' }));
    expect(onLegChange).toHaveBeenLastCalledWith('stop', 153);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Objectif' }));
    expect(onLegChange).toHaveBeenLastCalledWith('target', null);
    fireEvent.change(screen.getByLabelText('Prix objectif'), { target: { value: '143,995' } });
    expect(onLegChange).toHaveBeenLastCalledWith('target', 144);
    expect(screen.getByText('Ouvre une position sans stop attaché, objectif à 144,00.')).toBeTruthy();
  });

  it('offers the extended hours of a US stock alone, to a limit, and says so before it leaves', () => {
    const AAPL = { ...AIR, symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ' } as Instrument;
    const entry = { account: account(0), side: 'LONG' as const, price: 150, presetQty: { qty: 10, at: 1 } };
    simple({ ...entry, orderType: 'LMT' });
    expect(screen.queryByRole('checkbox', { name: 'Hors séance' })).toBeNull();
    cleanup();
    simple({ ...entry, instrument: AAPL, orderType: 'STP' });
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Hors séance' }).disabled).toBe(true);
    cleanup();
    simple({ ...entry, instrument: AAPL, orderType: 'LMT' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hors séance' }));
    // The shares asked by voice are typed in.
    fireEvent.click(screen.getByRole('button', { name: /^Acheter 10 AAPL/ }));
    expect(screen.getByRole('dialog', { name: "Confirmation de l'ordre", hidden: true }).textContent).toMatch(/Exécutable aussi hors séance/);
  });

  it('says what the position is worth in euros, and in the stock’s own currency beside', () => {
    const XIAOMI = { ...AIR, symbol: '1810', name: 'Xiaomi', currency: 'HKD', exchange: 'SEHK', lotSize: 200 } as Instrument;
    simple({ instrument: XIAOMI, account: account(0), lastPrice: 29.7, side: 'LONG', orderType: 'LMT', price: 30 });
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '200' } });
    // 200 × 30 HKD = 6 000 HKD, at 0,11 € the dollar of Hong Kong: 660 €.
    const size = screen.getByText('Taille de la position').nextSibling!.textContent!.replace(/\s/g, ' ');
    expect(size).toBe('660 € (6 000 HKD, 1 % du capital)');
  });

  it('buys a cryptocurrency at the market for an amount, without stop nor legs, and sells it in fractions', async () => {
    const { submission: sent } = simple({ instrument: BTC, account: account(0), lastPrice: 95_000, side: 'LONG', orderType: 'MKT', price: null, tickOf: tickRule({ minTick: 0.25, tickBands: [] } as never) });
    expect(screen.queryByRole('radio', { name: 'Stop' })).toBeNull();
    expect(screen.queryByLabelText(/^Stop/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Montant (USD)'), { target: { value: '95' } });
    expect(screen.getByText(/≈ 0,001 BTC au dernier cours/)).toBeTruthy();
    expect(screen.getByText('Ouvre une position sans stop : IBKR n’en prend pas sur une cryptomonnaie.')).toBeTruthy();
    // Opening a position: the summary first, which says how IBKR fills it.
    fireEvent.click(screen.getByRole('button', { name: /^Acheter BTC.USD au marché pour 95 USD/ }));
    expect(sent.send).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: "Confirmation de l'ordre", hidden: true }).textContent).toMatch(/exécuté tout de suite ou annulé/);
    cleanup();
    // The position held sold in fractions, at the click, with the amount left blank.
    const held = { ...account(0), positions: [{ symbol: 'BTC.USD', currency: 'USD', qty: 0.0025, avgCost: 90_000, marketPrice: 95_000, tracked: true }] } as unknown as Account;
    const { submission: sale } = simple({ instrument: BTC, account: held, lastPrice: 95_000, side: 'SHORT', orderType: 'LMT', price: 100_000, tickOf: tickRule({ minTick: 0.25, tickBands: [] } as never) });
    expect(screen.getByLabelText<HTMLInputElement>('Quantité').value).toBe('0,0025');
    expect(screen.getByText('Ferme 0,0025 des 0,0025 BTC de ta position.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Vendre 0,0025 BTC.USD/ }));
    await waitFor(() => expect(sale.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sale.send).mock.calls[0]![0]).toMatchObject({ kind: 'simple', symbol: 'BTC.USD', action: 'SELL', orderType: 'LMT', price: 100_000, qty: 0.0025, cashQty: null, stop: null, target: null });
  });

  it('offers a stop on the position a trailing distance, an entry its time in force, and sends them', async () => {
    // The long's stop at 149, the price at 152: trailing 3,00, or 1,97 %; an exit offers no time in force.
    const { submission: sent } = simple({});
    expect(screen.queryByRole('radiogroup', { name: 'Validité' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Stop suiveur/ }));
    expect(screen.getByText('à 3,00 du cours')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Écart en %' }));
    expect(screen.getByText('à 1,97 % du cours')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Vendre 30 AIR stop suiveur à 149/ }));
    await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
    const exit = vi.mocked(sent.send).mock.calls[0]![0];
    expect(exit).toMatchObject({ orderType: 'STP', price: 149, trail: { unit: 'percent', value: 1.97 } });
    expect(exit).not.toHaveProperty('tif');
    cleanup();

    // An entry: until cancelled as before, for the day once chosen, which its summary says; no trailing stop of its own.
    vi.useFakeTimers();
    const { submission: entry } = simple({ account: account(0), side: 'LONG', orderType: 'LMT', price: 150 });
    expect(screen.queryByRole('checkbox', { name: /Stop suiveur/ })).toBeNull();
    expect(screen.getByRole('radio', { name: 'À révocation' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Jour' }));
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /^Acheter 20 AIR/ }));
    expect(screen.getByRole('dialog', { name: "Confirmation de l'ordre", hidden: true }).textContent).toMatch(/Ordre simple, pour la journée/);
    act(() => void vi.advanceTimersByTime(700));
    fireEvent.click(screen.getByRole('button', { name: "Confirmer l'envoi", hidden: true }));
    expect(vi.mocked(entry.send).mock.calls[0]![0]).toMatchObject({ orderType: 'LMT', price: 150, qty: 20, tif: 'DAY' });
    expect(vi.mocked(entry.send).mock.calls[0]![0]).not.toHaveProperty('trail');
    vi.useRealTimers();
  });

  it('offers a bracket’s entry the day or until cancelled, none at the market, and its stop trailing at its distance', () => {
    const plan = { side: 'LONG' as const, entry: 152, stop: 149, target: 160 };
    const props = { plan, orderType: 'LMT' as const, tickOf, onSideChange: vi.fn(), onOrderTypeChange: vi.fn(), onPlanChange: vi.fn(), tif: 'DAY' as const, onTifChange: vi.fn(), trailUnit: null, onTrailUnitChange: vi.fn() };
    const { rerender } = render(<PlanSection {...props} />);
    expect(screen.getByRole('radio', { name: 'Jour' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'À révocation' }));
    expect(props.onTifChange).toHaveBeenCalledWith('GTC');
    fireEvent.click(screen.getByRole('checkbox', { name: /Stop suiveur/ }));
    expect(props.onTrailUnitChange).toHaveBeenCalledWith('amount');
    rerender(<PlanSection {...props} orderType="MKT" trailUnit="amount" />);
    expect(screen.queryByRole('radiogroup', { name: 'Validité' })).toBeNull();
    expect(screen.getByText('à 3,00 du cours')).toBeTruthy();
  });

  it('says a working order’s time in force, and a trailing stop as such', () => {
    const stop: WorkingOrder = { id: 's1', symbol: 'AIR', action: 'SELL', role: 'stop', price: 151.5, qty: 30, ownedByDesk: true, bracket: null, tif: 'GTC', trail: { unit: 'amount', value: 3 } };
    render(<PendingOrders orders={[stop]} account={account(30, [stop])} drafts={{}} tickOf={tickOf} onDraft={vi.fn()} />);
    expect(screen.getByText(/Stop suiveur 30/).textContent).toBe('Stop suiveur 30 · GTC');
  });

  it('holds every order, an exit too, while the page is cut from its engine, and says why', () => {
    const { submission: sent } = simple({ frozen: 'Moteur injoignable : les cours sont figés, rien ne part avant son retour.' });
    expect(screen.getByText(/^Moteur injoignable/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Vendre 30 AIR/ }));
    expect(sent.send).not.toHaveBeenCalled();
  });

  it('says what blocks an order: no quantity, IBKR away, a stop past the price', () => {
    simple({ account: account(0), side: 'LONG' });
    expect(screen.getByRole('status').textContent).toMatch(/quantité|actions/i);
    cleanup();
    simple({ account: { ...account(30), connected: false } as Account });
    expect(screen.getByRole('status').textContent).toMatch(/déconnecté/);
    expect(screen.getByRole('button', { name: /^Vendre/ })).toHaveProperty('disabled', true);
  });

  it('shows the day lock before the send: an entry held with its reason, an exit still leaves', () => {
    const lost = (held: number) => ({ ...account(held), dayPnl: 0, tradesToday: 4, observation: null }) as Account;
    const locked = { ...DEFAULT_LIMIT_CONFIG, dayLock: true };
    simple({ account: lost(0), limitConfig: locked, side: 'LONG', orderType: 'LMT', price: 150 });
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '20' } });
    expect(screen.getByRole('status').textContent).toMatch(/^Verrou du jour \(limite de 4 trades par jour atteinte\)/);
    expect(screen.getByRole('button', { name: /^Acheter 20 AIR/ })).toHaveProperty('disabled', true);
    cleanup();
    // The lock off, the same day sends; the lock on, the stop of the position held sends.
    simple({ account: lost(0), side: 'LONG', orderType: 'LMT', price: 150 });
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '20' } });
    expect(screen.getByRole('button', { name: /^Acheter 20 AIR/ })).toHaveProperty('disabled', false);
    cleanup();
    simple({ account: lost(30), limitConfig: locked });
    expect(screen.getByRole('button', { name: /^Vendre 30 AIR/ })).toHaveProperty('disabled', false);
  });

  it('offers the setups of the trader’s list in one tap, not the retired ones, and takes one back on a second tap', async () => {
    const tags = { setups: [{ id: 'breakout', name: 'Cassure', retired: false }, { id: 'gap', name: 'Gap', retired: true }, { id: 'flag', name: 'Drapeau', retired: false }], mistakes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(tags), { status: 200, headers: { 'content-type': 'application/json', etag: '"1"' } })));
    const onChange = vi.fn();
    const { rerender } = render(<SetupChoice value={null} onChange={onChange} />);
    const group = await screen.findByRole('group', { name: 'Setup' });
    await waitFor(() => expect(group.textContent).toContain('Drapeau'));
    expect(screen.queryByRole('button', { name: 'Gap' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Drapeau' }));
    expect(onChange).toHaveBeenLastCalledWith('flag');
    rerender(<SetupChoice value="flag" onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Drapeau' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Drapeau' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('names a new setup from the ticket, kept in the list and picked at once; a name the list holds picks that one, retired or not', async () => {
    const tags = { setups: [{ id: 'breakout', name: 'Cassure', retired: false }, { id: 'gap', name: 'Gap', retired: true }], mistakes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(tags), { status: 200, headers: { 'content-type': 'application/json', etag: '"1"' } })));
    function Choice() {
      const [setup, setSetup] = useState<string | null>(null);
      return <SetupChoice value={setup} onChange={setSetup} />;
    }
    render(<Choice />);
    const names = () => within(screen.getByRole('group', { name: 'Setup' })).getAllByRole('button').map((button) => button.textContent);
    const picked = () => screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent);
    await waitFor(() => expect(names()).toEqual(['Cassure', '+']));
    const add = (name: string, key: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Nouveau setup' }));
      const field = screen.getByRole('textbox', { name: 'Nouveau setup' });
      fireEvent.change(field, { target: { value: name } });
      fireEvent.keyDown(field, { key });
    };
    add('Drapeau', 'Escape');
    expect(names()).toEqual(['Cassure', '+']);
    add(' Drapeau ', 'Enter');
    expect([names(), picked()]).toEqual([['Cassure', 'Drapeau', '+'], ['Drapeau']]);
    add('gap', 'Enter');
    expect([names(), picked()]).toEqual([['Cassure', 'Gap', 'Drapeau', '+'], ['Gap']]);
    // Left empty, the field goes.
    fireEvent.click(screen.getByRole('button', { name: 'Nouveau setup' }));
    fireEvent.blur(screen.getByRole('textbox', { name: 'Nouveau setup' }));
    expect(names()).toEqual(['Cassure', 'Gap', 'Drapeau', '+']);
  });

  it("keeps the cancel's confirmation in view when the stock's last order goes, a moment, and on the Simulation names it", async () => {
    const stop: WorkingOrder = { id: 's1', symbol: 'AIR', action: 'SELL', role: 'stop', price: 149, qty: 30, ownedByDesk: true, bracket: null };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const onSimulation = { ...account(30, [stop]), simulated: true } as Account;
    const { rerender } = render(<PendingOrders orders={[stop]} account={onSimulation} drafts={{}} tickOf={tickOf} onDraft={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(screen.getByText('Annulé dans la Simulation, il ne revient pas.', { exact: false })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: "Supprimer l'ordre" }).at(-1)!));
    // The engine's next account has no order left on the stock: the confirmation stays where the section was.
    rerender(<PendingOrders orders={[]} account={{ ...onSimulation, orders: [] } as Account} drafts={{}} tickOf={tickOf} onDraft={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Ordre annulé.'));
  });

  it("lists the stock's orders: a desk order's price typed and applied or put back, an order placed elsewhere read only", async () => {
    const stop: WorkingOrder = { id: 's1', symbol: 'AIR', action: 'SELL', role: 'stop', price: 149, qty: 30, ownedByDesk: true, bracket: null };
    const tws: WorkingOrder = { id: 't1', symbol: 'AIR', action: 'SELL', role: 'target', price: 160, qty: 30, ownedByDesk: false, bracket: null };
    const asked: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => (asked.push(JSON.parse(init.body as string)), new Response(null, { status: 204 }))));
    const onDraft = vi.fn();
    render(<PendingOrders orders={[stop, tws]} account={account(30, [stop, tws])} drafts={{}} tickOf={tickOf} onDraft={onDraft} />);
    expect(screen.getByText('passé hors du poste (TWS)')).toBeTruthy();
    const price = screen.getByLabelText('Prix stop');
    fireEvent.change(price, { target: { value: '148' } });
    expect(onDraft).toHaveBeenLastCalledWith('s1', 148);
    cleanup();
    render(<PendingOrders orders={[stop]} account={account(30, [stop])} drafts={{ s1: 148 }} tickOf={tickOf} onDraft={onDraft} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rétablir' }));
    expect(onDraft).toHaveBeenLastCalledWith('s1', null);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Appliquer' })));
    await waitFor(() => expect(asked).toEqual([{ price: 148 }]));
  });
});
