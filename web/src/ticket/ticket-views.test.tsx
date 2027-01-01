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
    vi.useRealTimers();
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

  it('sizes by a preset or a notch of the bar, stands the bar at the risk of the shares typed, and warns past 2%', () => {
    // 5 € a share at risk, on 50 000 €: 100 shares make 1 %.
    const plan = { side: 'LONG' as const, entry: 100, stop: 95, target: 110 };
    function Size() {
      const [size, setSize] = useState<{ riskPct: number; shares?: number }>({ riskPct: NO_RISK });
      const sizing = { nav: 50_000, fxToBase: 1, ...size };
      return <SizeSection sizing={sizing} exposure={sizePlan(plan, sizing)} currency="EUR" onRiskPctChange={(riskPct) => setSize({ riskPct })} onSharesChange={(shares) => setSize({ ...size, shares })} />;
    }
    render(<Size />);
    const bar = screen.getByRole<HTMLInputElement>('slider', { name: 'Risk' });
    const shares = screen.getByLabelText<HTMLInputElement>('Quantity');
    const checked = () => screen.queryAllByRole('radio', { checked: true }).map((radio) => radio.textContent);
    const now = () => [bar.getAttribute('aria-valuetext'), shares.value, ...checked()].map((shown) => String(shown).replace(/\s/g, ' '));
    const place = () => Number(bar.valueAsNumber.toFixed(1));
    const move = (to: number) => fireEvent.change(bar, { target: { value: String(to) } });
    const type = (value: string) => fireEvent.change(shares, { target: { value } });
    const warned = () => screen.queryByText(/^More than 2% of your equity at risk on a single trade\.$/) !== null;
    expect([place(), ...now()]).toEqual([0, '0%', '']);
    // Up to 2 % on its first half, by a quarter of a percent; past it by half a percent, ever faster to the whole capital.
    move(36);
    expect([place(), ...now()]).toEqual([37.5, '1.5%', '150']);
    move(32);
    expect([place(), ...now()]).toEqual([31.3, '1.25%', '125']);
    move(12);
    expect([place(), ...now()]).toEqual([12.5, '0.5%', '50', '0.5%']);
    move(50);
    expect([...now(), warned()]).toEqual(['2%', '200', false]);
    move(56);
    expect([place(), ...now(), warned()]).toEqual([57.8, '2.5%', '250', true]);
    move(75);
    expect([...now(), warned()]).toEqual(['7.5%', '750', true]);
    move(100);
    expect(now()).toEqual(['100%', '10,000']);
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(now()).toEqual(['100%', '10,000']);
    fireEvent.click(screen.getByRole('radio', { name: /^0\.25/ }));
    expect([place(), ...now(), warned()]).toEqual([6.3, '0.25%', '25', '0.25%', false]);

    // Typed: the bar follows at once, no Enter needed, between two notches.
    type('37');
    expect([place(), ...now()]).toEqual([9.3, '0.37%', '37']);
    // Not a whole number: the last one stands, back in the field on leaving it.
    type('12.5');
    expect(now()).toEqual(['0.37%', '12.5']);
    fireEvent.blur(shares);
    expect(now()).toEqual(['0.37%', '37']);
    // The arrows go to the next notch on their side, and the field still in use shows the shares it makes.
    type('38');
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(now()).toEqual(['0.25%', '25', '0.25%']);
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(now()).toEqual(['0%', '']);
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(now()).toEqual(['0%', '']);
    type('38');
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    expect(now()).toEqual(['0.5%', '50', '0.5%']);
    // Held, the thumb follows the hand between two notches, and settles on the one taken once let go, wherever that is.
    fireEvent.pointerDown(bar);
    move(34);
    expect([place(), ...now()]).toEqual([34, '1.25%', '125']);
    fireEvent.pointerUp(document.body);
    expect([place(), ...now()]).toEqual([31.3, '1.25%', '125']);
    // More than the capital: the bar stands at its end, the figure says the risk.
    type('12000');
    expect([place(), ...now(), warned()]).toEqual([100, '120%', '12000', true]);
  });

  it('sends a stop against the position held at the click, without summary, its whole quantity by default', async () => {
    const { submission: sent, onConfirmed } = simple({});
    expect(screen.getByText(/^Closes 30 of your 30 shares\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Sell 30 AIR/ }));
    await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sent.send).mock.calls[0]![0]).toMatchObject({ kind: 'simple', mode: 'paper', symbol: 'AIR', action: 'SELL', orderType: 'STP', price: 149, qty: 30, stop: null, target: null });
    expect(onConfirmed).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: "Order confirmation" })?.hasAttribute('open') ?? false).toBe(false);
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
          price={149} onPriceChange={vi.fn()} legs={{ stop: null, target: null }} onLegChange={vi.fn()} submission={sent} onConfirmed={vi.fn()} stopAlone={stopAlone} working={stopAlone && <p>Working</p>}
        />
      );
    }
    const { rerender } = render(<Window stopAlone={false} />);
    const pick = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Trailing stop/ }));
    pick('Stop limit');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Outside regular hours' }));
    pick('Stop');

    rerender(<Window stopAlone />);
    const kinds = () => screen.getAllByRole('radio').map((radio) => radio.textContent);
    const fields = () => screen.getAllByRole('textbox').map((field) => (field as HTMLInputElement).labels![0]!.textContent);
    expect([kinds(), fields(), screen.queryAllByRole('checkbox')]).toEqual([['Stop', 'Stop limit'], ['Price', 'Shares'], []]);
    expect(screen.getByText('Working')).toBeTruthy();
    const leave = async () => {
      vi.mocked(sent.send).mockClear();
      fireEvent.click(screen.getByRole('button', { name: /^Sell 30 MSFT/ }));
      await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
      return vi.mocked(sent.send).mock.calls[0]![0];
    };
    const stop = await leave();
    expect(stop).toMatchObject({ orderType: 'STP', action: 'SELL', price: 149, qty: 30, outsideRth: false });
    expect(stop).not.toHaveProperty('trail');
    pick('Stop limit');
    expect(fields()).toEqual(['Price', 'Limit', 'Shares']);
    expect(await leave()).toMatchObject({ orderType: 'STPLMT', price: 149, limitPrice: 148.26, outsideRth: false });
    // More shares than held: held back, and never offered a stop and a target of its own.
    fireEvent.change(screen.getByLabelText('Shares'), { target: { value: '40' } });
    expect(screen.getByRole('status').textContent).toBe('Your position is only 30 shares.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Sell/ }).disabled).toBe(true);
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('says in a few words what a stop alone loses or keeps, on the shares it takes', () => {
    const said = (props: Partial<Parameters<typeof SimpleOrder>[0]>, shares = '30') => {
      simple({ stopAlone: true, ...props });
      fireEvent.change(screen.getByLabelText('Shares'), { target: { value: shares } });
      const line = screen.getByRole('status').textContent!.replace(/\s/g, ' ');
      cleanup();
      return line;
    };
    // Bought at 150.
    expect(said({ price: 149 })).toBe('Loss at stop: €30');
    expect(said({ price: 151 }, '10')).toBe('Gain at stop: €10');
    // Sold short at 150, bought back higher.
    expect(said({ account: account(-30), side: 'LONG', price: 155 })).toBe('Loss at stop: €150');
    // What the position cost not known: no figure rather than a wrong one.
    const { positions, ...rest } = account(30);
    expect(said({ account: { ...rest, positions: positions.map((each) => ({ ...each, avgCost: Number.NaN })) } })).toBe('');
  });

  it('asks for the summary before an order that opens a position, and shows what its stop and target commit', async () => {
    const { submission: sent } = simple({ account: account(0), side: 'LONG', orderType: 'LMT', price: 150, legs: { stop: 147, target: 160 } });
    fireEvent.change(screen.getByLabelText('Shares'), { target: { value: '20' } });
    expect(screen.getByText(/^Opens a position, stop at 147\.00, target at 160\.00\./)).toBeTruthy();
    expect(screen.getByText('Risk at stop').nextSibling!.textContent!.replace(/\s/g, ' ')).toMatch(/€60/);
    fireEvent.click(screen.getByRole('button', { name: /^Buy 20 AIR/ }));
    expect(sent.send).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: "Order confirmation", hidden: true }).hasAttribute('open')).toBe(true);
  });

  it('asks for the summary before an exit too while the paper account stands in for the live one, and says the real position does not change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const NOTE = 'Paper account: your real position does not change.';
    for (const standIn of ['cut', 'back'] as const) {
      const { submission: sent } = simple({ account: { ...account(30), standIn } });
      fireEvent.click(screen.getByRole('button', { name: /^Sell 30 AIR/ }));
      expect(sent.send).not.toHaveBeenCalled();
      const recap = screen.getByRole('dialog', { name: 'Order confirmation', hidden: true });
      expect(recap.hasAttribute('open')).toBe(true);
      expect(within(recap).getByText(NOTE)).toBeTruthy();
      expect(recap.textContent).toContain('Single order, good till cancelled. Closes 30 of your 30 shares.');
      await act(async () => void (await vi.advanceTimersByTimeAsync(700)));
      fireEvent.click(within(recap).getByRole('button', { name: 'Confirm and send', hidden: true }));
      await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
      cleanup();
    }
    // On the account the trader picked, an exit leaves at the click, and an entry's summary says nothing of it.
    const { submission: sent } = simple({});
    fireEvent.click(screen.getByRole('button', { name: /^Sell 30 AIR/ }));
    expect(sent.send).toHaveBeenCalledTimes(1);
    cleanup();
    simple({ account: account(0), side: 'LONG', orderType: 'LMT', price: 150, presetQty: { qty: 10, at: 1 } });
    fireEvent.click(screen.getByRole('button', { name: /^Buy 10 AIR/ }));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('starts a stop limit’s limit half a percent past its stop, takes the one typed, and an Escape puts a price back', async () => {
    const { submission: sent, onPriceChange } = simple({ orderType: 'STPLMT', price: 149 });
    const limit = screen.getByLabelText<HTMLInputElement>('Limit');
    // 149 less 0,5 %, 148,255, on the stock's tick of 0,02.
    expect(limit.value).toBe('148.26');
    fireEvent.focus(limit);
    fireEvent.change(limit, { target: { value: '148.015' } });
    fireEvent.blur(limit);
    expect(limit.value).toBe('148.02');

    const price = screen.getByLabelText<HTMLInputElement>('Price');
    fireEvent.focus(price);
    fireEvent.change(price, { target: { value: '1490' } });
    expect(onPriceChange).toHaveBeenLastCalledWith(1490);
    fireEvent.keyDown(price, { key: 'Escape' });
    expect(onPriceChange).toHaveBeenLastCalledWith(149);
    expect(price.value).toBe('149.00');
    // Letters are no price: nothing changes.
    fireEvent.change(price, { target: { value: 'abc' } });
    expect(onPriceChange).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: /^Sell 30 AIR/ }));
    await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sent.send).mock.calls[0]![0]).toMatchObject({ orderType: 'STPLMT', price: 149, limitPrice: 148.02, qty: 30 });
  });

  it('places a stop and a target where they are ticked, on the side of the order, and takes them off with it', () => {
    const { onLegChange } = simple({ account: account(0), side: 'SHORT', orderType: 'LMT', price: 150, legs: { stop: null, target: 144 } });
    // A short: its stop 2 % above the price, its target ticked off.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Stop' }));
    expect(onLegChange).toHaveBeenLastCalledWith('stop', 153);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Target' }));
    expect(onLegChange).toHaveBeenLastCalledWith('target', null);
    fireEvent.change(screen.getByLabelText('target price'), { target: { value: '143.995' } });
    expect(onLegChange).toHaveBeenLastCalledWith('target', 144);
    expect(screen.getByText('Opens a position without an attached stop, target at 144.00.')).toBeTruthy();
  });

  it('offers the extended hours of a US stock alone, to a limit, and says so before it leaves', () => {
    const AAPL = { ...AIR, symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ' } as Instrument;
    const entry = { account: account(0), side: 'LONG' as const, price: 150, presetQty: { qty: 10, at: 1 } };
    simple({ ...entry, orderType: 'LMT' });
    expect(screen.queryByRole('checkbox', { name: 'Outside regular hours' })).toBeNull();
    cleanup();
    simple({ ...entry, instrument: AAPL, orderType: 'STP' });
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Outside regular hours' }).disabled).toBe(true);
    cleanup();
    simple({ ...entry, instrument: AAPL, orderType: 'LMT' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Outside regular hours' }));
    // The shares asked by voice are typed in.
    fireEvent.click(screen.getByRole('button', { name: /^Buy 10 AAPL/ }));
    expect(screen.getByRole('dialog', { name: "Order confirmation", hidden: true }).textContent).toMatch(/Also fills outside regular hours/);
  });

  it('says what the position is worth in euros, and in the stock’s own currency beside', () => {
    const XIAOMI = { ...AIR, symbol: '1810', name: 'Xiaomi', currency: 'HKD', exchange: 'SEHK', lotSize: 200 } as Instrument;
    simple({ instrument: XIAOMI, account: account(0), lastPrice: 29.7, side: 'LONG', orderType: 'LMT', price: 30 });
    fireEvent.change(screen.getByLabelText('Shares'), { target: { value: '200' } });
    // 200 × 30 HKD = 6 000 HKD, at 0,11 € the dollar of Hong Kong: 660 €.
    const size = screen.getByText('Position size').nextSibling!.textContent!.replace(/\s/g, ' ');
    expect(size).toBe('€660 (HK$6,000, 1% of equity)');
  });

  it('buys a cryptocurrency at the market for an amount, without stop nor legs, and sells it in fractions', async () => {
    const { submission: sent } = simple({ instrument: BTC, account: account(0), lastPrice: 95_000, side: 'LONG', orderType: 'MKT', price: null, tickOf: tickRule({ minTick: 0.25, tickBands: [] } as never) });
    expect(screen.queryByRole('radio', { name: 'Stop' })).toBeNull();
    expect(screen.queryByLabelText(/^Stop/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '95' } });
    expect(screen.getByText(/≈ 0.001 BTC at the last price/)).toBeTruthy();
    expect(screen.getByText('Opens a position without a stop: IBKR does not take stops on crypto.')).toBeTruthy();
    // Opening a position: the summary first, which says how IBKR fills it.
    fireEvent.click(screen.getByRole('button', { name: /^Buy BTC.USD at market for 95 USD/ }));
    expect(sent.send).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: "Order confirmation", hidden: true }).textContent).toMatch(/At market, around .*, filled at once or cancelled\./);
    cleanup();
    // The position held sold in fractions, at the click, with the amount left blank.
    const held = { ...account(0), positions: [{ symbol: 'BTC.USD', currency: 'USD', qty: 0.0025, avgCost: 90_000, marketPrice: 95_000, tracked: true }] } as unknown as Account;
    const { submission: sale } = simple({ instrument: BTC, account: held, lastPrice: 95_000, side: 'SHORT', orderType: 'LMT', price: 100_000, tickOf: tickRule({ minTick: 0.25, tickBands: [] } as never) });
    expect(screen.getByLabelText<HTMLInputElement>('Quantity').value).toBe('0.0025');
    expect(screen.getByText(/^Closes 0\.0025 of your 0\.0025 BTC\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Sell 0\.0025 BTC.USD/ }));
    await waitFor(() => expect(sale.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sale.send).mock.calls[0]![0]).toMatchObject({ kind: 'simple', symbol: 'BTC.USD', action: 'SELL', orderType: 'LMT', price: 100_000, qty: 0.0025, cashQty: null, stop: null, target: null });
  });

  it('offers a stop on the position a trailing distance, an entry its time in force, and sends them', async () => {
    // The long's stop at 149, the price at 152: trailing 3,00, or 1,97 %; an exit offers no time in force.
    const { submission: sent } = simple({});
    expect(screen.queryByRole('radiogroup', { name: 'Time in force' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Trailing stop/ }));
    expect(screen.getByText('3.00 from the price')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Distance in %' }));
    expect(screen.getByText('1.97% from the price')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Sell 30 AIR trailing stop at 149/ }));
    await waitFor(() => expect(sent.send).toHaveBeenCalledTimes(1));
    const exit = vi.mocked(sent.send).mock.calls[0]![0];
    expect(exit).toMatchObject({ orderType: 'STP', price: 149, trail: { unit: 'percent', value: 1.97 } });
    expect(exit).not.toHaveProperty('tif');
    cleanup();

    // An entry: until cancelled as before, for the day once chosen, which its summary says; no trailing stop of its own.
    vi.useFakeTimers();
    const { submission: entry } = simple({ account: account(0), side: 'LONG', orderType: 'LMT', price: 150 });
    expect(screen.queryByRole('checkbox', { name: /Trailing stop/ })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Good till cancelled' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Day' }));
    fireEvent.change(screen.getByLabelText('Shares'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /^Buy 20 AIR/ }));
    expect(screen.getByRole('dialog', { name: "Order confirmation", hidden: true }).textContent).toMatch(/Single order, good for the day\./);
    act(() => void vi.advanceTimersByTime(700));
    fireEvent.click(screen.getByRole('button', { name: "Confirm and send", hidden: true }));
    expect(vi.mocked(entry.send).mock.calls[0]![0]).toMatchObject({ orderType: 'LMT', price: 150, qty: 20, tif: 'DAY' });
    expect(vi.mocked(entry.send).mock.calls[0]![0]).not.toHaveProperty('trail');
    vi.useRealTimers();
  });

  it('offers a bracket’s entry the day or until cancelled, none at the market, and its stop trailing at its distance', () => {
    const plan = { side: 'LONG' as const, entry: 152, stop: 149, target: 160 };
    const props = { plan, orderType: 'LMT' as const, tickOf, onSideChange: vi.fn(), onOrderTypeChange: vi.fn(), onPlanChange: vi.fn(), tif: 'DAY' as const, onTifChange: vi.fn(), trailUnit: null, onTrailUnitChange: vi.fn() };
    const { rerender } = render(<PlanSection {...props} />);
    expect(screen.getByRole('radio', { name: 'Day' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Good till cancelled' }));
    expect(props.onTifChange).toHaveBeenCalledWith('GTC');
    fireEvent.click(screen.getByRole('checkbox', { name: /Trailing stop/ }));
    expect(props.onTrailUnitChange).toHaveBeenCalledWith('amount');
    rerender(<PlanSection {...props} orderType="MKT" trailUnit="amount" />);
    expect(screen.queryByRole('radiogroup', { name: 'Time in force' })).toBeNull();
    expect(screen.getByText('3.00 from the price')).toBeTruthy();
  });

  it('says a working order’s time in force, and a trailing stop as such', () => {
    const stop: WorkingOrder = { id: 's1', symbol: 'AIR', action: 'SELL', role: 'stop', price: 151.5, qty: 30, ownedByDesk: true, bracket: null, tif: 'GTC', trail: { unit: 'amount', value: 3 } };
    render(<PendingOrders orders={[stop]} account={account(30, [stop])} drafts={{}} tickOf={tickOf} onDraft={vi.fn()} />);
    expect(screen.getByText(/Trailing stop 30/).textContent).toBe('Trailing stop 30 · GTC');
  });

  it('holds every order, an exit too, while the page is cut from its engine, and says why', () => {
    const { submission: sent } = simple({ frozen: 'Engine unreachable: prices are frozen and no order is sent until it is back.' });
    expect(screen.getByText(/^Engine unreachable/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Sell 30 AIR/ }));
    expect(sent.send).not.toHaveBeenCalled();
  });

  it('says what blocks an order: no quantity, IBKR away, a stop past the price', () => {
    simple({ account: account(0), side: 'LONG' });
    expect(screen.getByRole('status').textContent).toMatch(/quantity|shares/i);
    cleanup();
    simple({ account: { ...account(30), connected: false } as Account });
    expect(screen.getByRole('status').textContent).toMatch(/disconnected/);
    expect(screen.getByRole('button', { name: /^Sell/ })).toHaveProperty('disabled', true);
  });

  it('shows the day lock before the send: an entry held with its reason, an exit still leaves', () => {
    const lost = (held: number) => ({ ...account(held), dayPnl: 0, tradesToday: 4, observation: null }) as Account;
    const locked = { ...DEFAULT_LIMIT_CONFIG, dayLock: true };
    simple({ account: lost(0), limitConfig: locked, side: 'LONG', orderType: 'LMT', price: 150 });
    fireEvent.change(screen.getByLabelText('Shares'), { target: { value: '20' } });
    expect(screen.getByRole('status').textContent).toMatch(/^Day lock \(limit of 4 trades a day reached\)/);
    expect(screen.getByRole('button', { name: /^Buy 20 AIR/ })).toHaveProperty('disabled', true);
    cleanup();
    // The lock off, the same day sends; the lock on, the stop of the position held sends.
    simple({ account: lost(0), side: 'LONG', orderType: 'LMT', price: 150 });
    fireEvent.change(screen.getByLabelText('Shares'), { target: { value: '20' } });
    expect(screen.getByRole('button', { name: /^Buy 20 AIR/ })).toHaveProperty('disabled', false);
    cleanup();
    simple({ account: lost(30), limitConfig: locked });
    expect(screen.getByRole('button', { name: /^Sell 30 AIR/ })).toHaveProperty('disabled', false);
  });

  it('offers the setups of the trader’s list in one tap, not the retired ones, and takes one back on a second tap', async () => {
    const tags = { setups: [{ id: 'breakout', name: 'Breakout', retired: false }, { id: 'gap', name: 'Gap', retired: true }, { id: 'flag', name: 'Drapeau', retired: false }], mistakes: [] };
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
    const tags = { setups: [{ id: 'breakout', name: 'Breakout', retired: false }, { id: 'gap', name: 'Gap', retired: true }], mistakes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(tags), { status: 200, headers: { 'content-type': 'application/json', etag: '"1"' } })));
    function Choice() {
      const [setup, setSetup] = useState<string | null>(null);
      return <SetupChoice value={setup} onChange={setSetup} />;
    }
    render(<Choice />);
    const names = () => within(screen.getByRole('group', { name: 'Setup' })).getAllByRole('button').map((button) => button.textContent);
    const picked = () => screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent);
    await waitFor(() => expect(names()).toEqual(['Breakout', '+']));
    const add = (name: string, key: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'New setup' }));
      const field = screen.getByRole('textbox', { name: 'New setup' });
      fireEvent.change(field, { target: { value: name } });
      fireEvent.keyDown(field, { key });
    };
    add('Drapeau', 'Escape');
    expect(names()).toEqual(['Breakout', '+']);
    add(' Drapeau ', 'Enter');
    expect([names(), picked()]).toEqual([['Breakout', 'Drapeau', '+'], ['Drapeau']]);
    add('gap', 'Enter');
    expect([names(), picked()]).toEqual([['Breakout', 'Gap', 'Drapeau', '+'], ['Gap']]);
    // Left empty, the field goes.
    fireEvent.click(screen.getByRole('button', { name: 'New setup' }));
    fireEvent.blur(screen.getByRole('textbox', { name: 'New setup' }));
    expect(names()).toEqual(['Breakout', 'Gap', 'Drapeau', '+']);
  });

  it("keeps the cancel's confirmation in view when the stock's last order goes, a moment, and on the Simulation names it", async () => {
    const stop: WorkingOrder = { id: 's1', symbol: 'AIR', action: 'SELL', role: 'stop', price: 149, qty: 30, ownedByDesk: true, bracket: null };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const onSimulation = { ...account(30, [stop]), simulated: true } as Account;
    const { rerender } = render(<PendingOrders orders={[stop]} account={onSimulation} drafts={{}} tickOf={tickOf} onDraft={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Cancelling in the Simulation is final.', { exact: false })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: "Cancel order" }).at(-1)!));
    // The engine's next account has no order left on the stock: the confirmation stays where the section was.
    rerender(<PendingOrders orders={[]} account={{ ...onSimulation, orders: [] } as Account} drafts={{}} tickOf={tickOf} onDraft={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Order cancelled.'));
  });

  it("lists the stock's orders: a desk order's price typed and applied or put back, an order placed elsewhere read only", async () => {
    const stop: WorkingOrder = { id: 's1', symbol: 'AIR', action: 'SELL', role: 'stop', price: 149, qty: 30, ownedByDesk: true, bracket: null };
    const tws: WorkingOrder = { id: 't1', symbol: 'AIR', action: 'SELL', role: 'target', price: 160, qty: 30, ownedByDesk: false, bracket: null };
    const asked: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => (asked.push(JSON.parse(init.body as string)), new Response(null, { status: 204 }))));
    const onDraft = vi.fn();
    render(<PendingOrders orders={[stop, tws]} account={account(30, [stop, tws])} drafts={{}} tickOf={tickOf} onDraft={onDraft} />);
    expect(screen.getByText('placed outside the desk (TWS)')).toBeTruthy();
    const price = screen.getByLabelText('stop price');
    fireEvent.change(price, { target: { value: '148' } });
    expect(onDraft).toHaveBeenLastCalledWith('s1', 148);
    cleanup();
    render(<PendingOrders orders={[stop]} account={account(30, [stop])} drafts={{ s1: 148 }} tickOf={tickOf} onDraft={onDraft} />);
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    expect(onDraft).toHaveBeenLastCalledWith('s1', null);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Apply' })));
    await waitFor(() => expect(asked).toEqual([{ price: 148 }]));
  });
});
