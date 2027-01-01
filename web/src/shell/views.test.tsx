// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { Account, Company, Quote, TradeSummary, WorkingOrder } from '../../../shared/schemas.ts';
import { SESSION_LOST } from '../api.ts';
import { Caution, StandInCaution } from './Caution.tsx';
import { LoginGate } from './LoginGate.tsx';
import { CompanyMenu } from '../topbar/CompanyMenu.tsx';
import { TradesView } from '../trades/TradesView.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('views', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('opens the desk on its password, says a wrong one, and asks again once the session is lost', async () => {
    let authenticated = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === API.session && init?.method === 'POST') {
          const ok = JSON.parse(init.body as string).password === 'the right password';
          authenticated ||= ok;
          return ok ? new Response(null, { status: 204 }) : json({ error: 'Wrong password.' }, 401);
        }
        return json({ required: true, authenticated });
      }),
    );
    render(<LoginGate>The desk</LoginGate>);
    const password = await screen.findByLabelText('Password');
    fireEvent.change(password, { target: { value: 'faux' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open the desk' }));
    await screen.findByText('Wrong password.');
    fireEvent.change(password, { target: { value: 'the right password' } });
    fireEvent.submit(password.closest('form')!);
    await screen.findByText('The desk');
    authenticated = false;
    act(() => void window.dispatchEvent(new Event(SESSION_LOST)));
    await screen.findByRole('button', { name: 'Open the desk' });
  });

  it('opens at once a desk without password, and retries while the engine is away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let up = false;
    vi.stubGlobal('fetch', vi.fn(async () => (up ? json({ required: false, authenticated: true }) : Promise.reject(new TypeError('fetch failed')))));
    render(<LoginGate>The desk</LoginGate>);
    await screen.findByText(/Retrying in 3 s/);
    up = true;
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    await screen.findByText('The desk');
  });

  it('shows the link problem first, then what IBKR did, until dismissed', () => {
    const { rerender } = render(<Caution link={{ title: 'IBKR disconnected', detail: 'Prices frozen.' }} notice={{ at: 1, message: 'IBKR refused the stop.' }} />);
    expect(screen.getByRole('alert').textContent).toMatch(/IBKR disconnected/);
    const run = vi.fn();
    rerender(<Caution link={{ title: 'IBKR disconnected', detail: 'Prices frozen.', action: { label: 'Reconnect the demo account', run } }} notice={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect the demo account' }));
    expect(run).toHaveBeenCalledOnce();
    rerender(<Caution link={null} notice={{ at: 1, message: 'IBKR refused the stop.' }} />);
    expect(screen.getByRole('alert').textContent).toMatch(/IBKR refused the stop/);
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<Caution link={null} notice={{ at: 2, message: 'IBKR cancelled the target.' }} />);
    expect(screen.getByRole('alert').textContent).toMatch(/cancelled the target/);
  });

  it('says for as long as it lasts that the demo account stands in for the live one, with no way to hide it', () => {
    const on = (patch: Partial<Account>) => ({ mode: 'paper', simulated: false, connected: true, ...patch }) as Account;
    const read = () => [screen.getByRole('alert').textContent, ...screen.getAllByRole('button').map((each) => each.textContent)];
    const { rerender } = render(<StandInCaution account={on({ standIn: 'cut' })} />);
    expect(read()).toEqual([
      'Live account disconnectedYou are on the demo account. Your real positions and orders are at IBKR, not shown here.Reconnect the live accountStay on demo',
      'Reconnect the live account', 'Stay on demo',
    ]);
    expect(screen.getByRole('alert').dataset.lamp).toBe('amber');
    rerender(<StandInCaution account={on({ standIn: 'back' })} />);
    expect(read()).toEqual(['Live account is backYou are still on the demo account.Back to liveStay on demo', 'Back to live', 'Stay on demo']);
    // The demo account not to be had either, the Simulation stands in: what it has for prices, then which one is back.
    rerender(<StandInCaution account={on({ simulated: true, standIn: 'cut' })} />);
    expect(read()).toEqual([
      'Live and demo accounts disconnectedYou are on the Simulation: US stocks only, prices 15 min late. Your real positions and orders are at IBKR, not shown here.Reconnect the live accountStay on the simulation',
      'Reconnect the live account', 'Stay on the simulation',
    ]);
    const picked = vi.fn();
    window.addEventListener('desk:pick-account', (event) => picked((event as CustomEvent).detail));
    rerender(<StandInCaution account={on({ simulated: true, standIn: 'cut', paperBack: true })} />);
    expect(read()).toEqual(['Demo account is backYou are still on the simulation.Open the demo accountStay on the simulation', 'Open the demo account', 'Stay on the simulation']);
    fireEvent.click(screen.getByRole('button', { name: 'Open the demo account' }));
    expect(picked).toHaveBeenLastCalledWith({ mode: 'paper' });
    // The live one first, both being back.
    rerender(<StandInCaution account={on({ simulated: true, standIn: 'back', paperBack: true })} />);
    expect(read()).toEqual(['Live account is backYou are still on the simulation.Back to liveStay on the simulation', 'Back to live', 'Stay on the simulation']);
    fireEvent.click(screen.getByRole('button', { name: 'Stay on the simulation' }));
    expect(picked).toHaveBeenLastCalledWith({ mode: 'sim', stay: true });
    rerender(<StandInCaution account={on({})} />);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<StandInCaution account={null} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the next report in the bar and opens its details: date, EPS expected, the last reports with their surprise, the next ex-dividend', () => {
    const company: Company = {
      name: 'Airbus SE', sector: 'Industrials', industry: 'Aerospace & Defense', country: 'NL', employees: null, website: null,
      earnings: [
        { date: '2026-07-30', epsActual: 1.5, epsEstimate: 1.2 },
        { date: '2026-11-15', epsActual: null, epsEstimate: 3.01 },
      ],
      dividends: [{ exDate: '2027-04-21', payDate: null, amount: 3.2 }],
      splits: [],
    };
    render(<CompanyMenu company={company} today="2026-11-13" />);
    const button = screen.getByRole('button', { name: /^Earnings in 2 days/ });
    expect(button.textContent).toBe('Earnings in 2 days');
    fireEvent.click(button);
    expect(screen.getByText(/EPS expected 3\.01/)).toBeTruthy();
    expect(screen.getByText('+25%')).toBeTruthy();
    expect(screen.getByText('Next ex-dividend')).toBeTruthy();
    cleanup();
    const { container } = render(<CompanyMenu company={{ ...company, earnings: [] }} today="2026-11-13" />);
    expect(container.textContent).toBe('');
    cleanup();
    // Within ninety days of a report, its surprise beside it in the bar, and what it means in the menu; with no report
    // announced, the surprise alone.
    render(<CompanyMenu company={company} today="2026-08-12" />);
    const withSurprise = screen.getByRole('button', { name: /^Earnings on Nov 15/ });
    expect(withSurprise.textContent).toMatch(/EPS \+25%/);
    expect(withSurprise.querySelector('.text-good-ink')?.textContent).toBe('EPS +25%');
    fireEvent.click(withSurprise);
    expect(screen.getByText(/EPS 1\.50 against 1\.20 expected/)).toBeTruthy();
    expect(screen.getByText(/keep rising for about sixty sessions.*works against a short/)).toBeTruthy();
    cleanup();
    render(<CompanyMenu company={{ ...company, earnings: company.earnings.slice(0, 1) }} today="2026-08-12" />);
    expect(screen.getByRole('button', { name: 'Latest earnings: details' }).textContent).toBe('EPS +25%');
    cleanup();
    // A phone's bar has the room for the day alone; the button still says all of it.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<CompanyMenu company={company} today="2026-11-13" />);
    expect(screen.getByRole('button', { name: /^Earnings in 2 days/ }).textContent).toBe('Earn. Nov 15');
  });

  it('lists every trade on its row, the open ones on top and tinted, then the latest event first, nothing to unfold; the closed one makes its picture', async () => {
    const trade = (id: string, closedAt: number | null): TradeSummary => ({
      id, symbol: id === 'open' ? 'AIR' : 'TTE', currency: 'EUR', side: 'LONG', openedAt: 1_700_000_000_000, closedAt, qty: 10,
      entryPrice: id === 'before' ? null : 58, exitPrice: closedAt ? 60 : null, pnl: closedAt ? 18 : null, commissions: 2, r: closedAt ? 1.2 : null, decision: null, review: null, setup: null, mistakes: [],
    });
    vi.stubGlobal('fetch', vi.fn(async () => json([trade('open', null), trade('closed', 1_700_000_100_000), trade('before', null)])));
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} quotes={{}} />);
    await screen.findByRole('cell', { name: 'AIR' });
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    // The open trades on top, even with a trade closed since they opened; the closed one below them.
    expect(rows.map((row) => row.className.includes('bg-set/10'))).toEqual([true, true, false]);
    expect(rows[2]!.textContent).toContain('TTE');
    expect(screen.getByText('before the records')).toBeTruthy();
    // One stock alone, then by result: the open trades (no P&L yet) still on top.
    fireEvent.change(screen.getByRole('combobox', { name: 'Symbol' }), { target: { value: 'AIR' } });
    expect(screen.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual([expect.stringContaining('AIR')]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Symbol' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'pnl' } });
    expect(screen.getAllByRole('row')[3]!.textContent).toContain('TTE');
    // Nothing unfolds under a row: the closed trade's buttons are its mistakes' list and its picture, which the open ones have not.
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Mistakes of the TTE trade', 'Picture of the TTE trade']);
    fireEvent.click(screen.getByRole('button', { name: 'Picture of the TTE trade' }));
    const dialog = await screen.findByRole('dialog', { name: 'Trade picture' });
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(within(dialog).getByLabelText('Show the result in EUR')).toBeTruthy();
    cleanup();
    vi.stubGlobal('fetch', vi.fn(async () => json([])));
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} quotes={{}} />);
    await screen.findByText(/No trade yet\./);
  });

  it('shows an open trade’s P&L at the last price, long and short, in the account’s currency, and nothing it cannot know', async () => {
    const trade = (symbol: string, side: 'LONG' | 'SHORT'): TradeSummary => ({
      id: symbol, symbol, currency: 'USD', side, openedAt: 1_700_000_000_000, closedAt: null, qty: 10,
      entryPrice: 100, exitPrice: null, pnl: null, commissions: 1, r: null, decision: null, review: null, setup: null, mistakes: [],
    });
    const position = (symbol: string, qty: number, marketPrice: number) => ({ symbol, qty, avgCost: 100, currency: 'USD', marketPrice, tracked: true });
    const account = {
      mode: 'live', connected: true, orders: [], fxToBase: { USD: 0.5 },
      // Quoted; at the broker's price alone; priced nowhere; held the other way round than the trade.
      positions: [position('UP', 10, 101), position('DOWN', -10, 104), position('BLIND', 10, Number.NaN), position('FLIP', -10, 90)],
    } as unknown as Account;
    vi.stubGlobal('fetch', vi.fn(async () => json([trade('UP', 'LONG'), trade('DOWN', 'SHORT'), trade('BLIND', 'LONG'), trade('FLIP', 'LONG')])));
    const quotes = { UP: { symbol: 'UP', last: 110 } } as unknown as Readonly<Record<string, Quote>>;
    render(<TradesView baseCurrency="EUR" account={account} instruments={[]} quotes={quotes} />);
    await screen.findByRole('cell', { name: 'UP' });
    const pnl = (symbol: string) => within(screen.getAllByRole('row').find((r) => r.textContent!.includes(symbol))!).getAllByRole('cell')[7]!.textContent!.replace(/\s/g, ' ');
    // 10 × (110 − 100) × 0.5, then −10 × (104 − 100) × 0.5.
    expect(pnl('UP')).toBe('+€50');
    expect(pnl('DOWN')).toBe('-€20');
    expect(pnl('BLIND')).toBe('—');
    expect(pnl('FLIP')).toBe('—');
    // By result, the open trades follow the P&L they show.
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'pnl' } });
    expect(screen.getAllByRole('row').slice(1, 3).map((r) => within(r).getAllByRole('cell')[2]!.textContent)).toEqual(['UP', 'DOWN']);
  });

  it('sets the setup of a trade without one, keeps the ticket’s, tags the mistakes of a closed trade with Hermes’ proposals marked, and filters by setup', async () => {
    const trade = (id: string, patch: Partial<TradeSummary>): TradeSummary => ({
      id, symbol: id.toUpperCase(), currency: 'EUR', side: 'LONG', openedAt: 1_700_000_000_000, closedAt: 1_700_000_100_000, qty: 10,
      entryPrice: 58, exitPrice: 60, pnl: 18, commissions: 2, r: 1, decision: null, review: null, setup: null, mistakes: [], ...patch,
    });
    const trades = [
      trade('desk', { decision: { setup: 'breakout', stop: 57, target: 62 }, setup: 'breakout', review: { verdict: 'early_exit', reasons: 'Out before.', reviewedAt: 1_700_000_200_000, brokenRules: [], mistakes: ['moved-stop'] } }),
      trade('tws', {}),
      trade('held', { closedAt: null, exitPrice: null, pnl: null, r: null }),
    ];
    const patched: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          const body = JSON.parse(init.body as string) as Partial<TradeSummary>;
          patched.push({ url, body });
          return json({ ...trades.find((t) => url.endsWith(`/${t.id}`)), ...body });
        }
        return url === API.trades ? json(trades) : json({ error: 'none' }, 404);
      }),
    );
    render(<TradesView baseCurrency="EUR" account={null} instruments={[]} quotes={{}} />);
    await screen.findByRole('cell', { name: 'DESK' });
    const row = (symbol: string) => screen.getAllByRole('row').find((r) => r.textContent!.includes(symbol))!;
    // Picked in the ticket: shown, not changeable. Placed elsewhere: chosen here, the retired setups not offered.
    expect(within(row('DESK')).queryByRole('combobox')).toBeNull();
    expect(within(row('DESK')).getByText('Breakout')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Setup of the TWS trade' }), { target: { value: 'pullback' } });
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Setup of the TWS trade' }).value).toBe('pullback');
    await waitFor(() => expect(patched).toEqual([{ url: `${API.trades}/tws`, body: { setup: 'pullback' } }]));
    // Hermes' proposal waits in the button until the trader ticks it; an open trade has no mistakes yet.
    expect(within(row('DESK')).getByRole('button', { name: 'Mistakes of the DESK trade' }).textContent).toBe('Hermes: Stop moved');
    expect(within(row('DESK')).getByText('proposed by Hermes')).toBeTruthy();
    fireEvent.click(within(row('DESK')).getByRole('checkbox', { name: /Stop moved/, hidden: true }));
    // Ticked at once, a second one added to it before the engine answers.
    fireEvent.click(within(row('DESK')).getByRole('checkbox', { name: 'FOMO', hidden: true }));
    expect(within(row('DESK')).getByRole('button', { name: 'Mistakes of the DESK trade' }).textContent).toBe('Stop moved, FOMO');
    await waitFor(() => expect(patched.at(-1)).toEqual({ url: `${API.trades}/desk`, body: { mistakes: ['moved-stop', 'fomo'] } }));
    expect(within(row('HELD')).queryByRole('button', { name: /Mistakes/ })).toBeNull();
    // Filtered on a setup, or on the trades still without one.
    fireEvent.change(screen.getByRole('combobox', { name: 'Setup' }), { target: { value: 'breakout' } });
    expect(screen.getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual([expect.stringContaining('DESK')]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Setup' }), { target: { value: '!none' } });
    expect(screen.getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual([expect.stringContaining('HELD')]);
  });

  it('gives a phone each trade on a line, its result and its R in sight, the rest under a touch', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const trade = (id: string, patch: Partial<TradeSummary>): TradeSummary => ({
      id, symbol: id, currency: 'EUR', side: 'LONG', openedAt: 1_700_000_000_000, closedAt: 1_700_000_100_000, qty: 10,
      entryPrice: 58, exitPrice: 60, pnl: 18, commissions: 2, r: 1.5, decision: null, review: null, setup: null, mistakes: [], ...patch,
    });
    vi.stubGlobal('fetch', vi.fn(async () => json([trade('TWS', {}), trade('HELD', { closedAt: null, exitPrice: null, pnl: null, r: null, entryPrice: null })])));
    const order = { id: '1', symbol: 'SPCX', action: 'BUY', role: 'entry', price: null, qty: 100, ownedByDesk: true, bracket: null } as WorkingOrder;
    render(<TradesView baseCurrency="EUR" account={{ mode: 'paper', connected: true, positions: [], orders: [order], fxToBase: {} } as unknown as Account} instruments={[]} quotes={{}} />);
    await screen.findByText('TWS', { selector: 'b' });
    expect(screen.queryByRole('table')).toBeNull();
    const lines = [...document.querySelectorAll('summary')].map((line) => line.textContent!.replace(/\s/g, ' '));
    expect(lines).toEqual([expect.stringMatching(/^SPCX.*100waitingat market$/), expect.stringMatching(/^HELD.*10open—$/), expect.stringMatching(/^TWS.*\+€18\+1\.5 R$/)]);
    // One open at a time, and in it what the desk has in its other columns.
    expect(new Set([...document.querySelectorAll('details')].map((each) => each.getAttribute('name')))).toEqual(new Set(['trade']));
    const inside = (symbol: string) => within(screen.getByText(symbol, { selector: 'b' }).closest('details')!);
    expect([...inside('TWS').getByText('Opened').closest('dl')!.querySelectorAll('dt')].map((each) => each.textContent)).toEqual(['Opened', 'Entry', 'Exit', 'Fees', 'Setup', 'Mistakes']);
    expect([...inside('HELD').getByText('Opened').closest('dl')!.querySelectorAll('dt')].map((each) => each.textContent)).toEqual(['Opened', 'Entry', 'Fees', 'Setup']);
    inside('HELD').getByText('before the records');
    fireEvent.click(inside('TWS').getByRole('button', { name: 'Share the trade as a picture', hidden: true }));
    await screen.findByRole('dialog', { name: 'Trade picture' });
    fireEvent.click(inside('SPCX').getByRole('button', { name: 'Cancel the SPCX entry', hidden: true }));
    await screen.findByRole('dialog', { name: "Cancel order" });
  });

  it('puts the entries still waiting at IBKR first, cancels the desk’s own after asking, and leaves the others alone', async () => {
    const order = (id: string, patch: Partial<WorkingOrder>): WorkingOrder => ({ id, symbol: 'SPCX', action: 'BUY', role: 'entry', price: null, qty: 100, ownedByDesk: true, bracket: null, ...patch });
    const orders = [order('1', {}), order('2', { symbol: 'TSLA', price: 398.1, orderType: 'LMT', ownedByDesk: false }), order('3', { role: 'stop', price: 131.38, action: 'SELL' })];
    const account = { mode: 'live', connected: true, positions: [], orders } as unknown as Account;
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json([]));
    vi.stubGlobal('fetch', fetch);
    render(<TradesView baseCurrency="EUR" account={account} instruments={[]} quotes={{}} />);
    await screen.findByText('SPCX');
    // The two entries, not the stop: a market one, a limit one placed outside the desk.
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('waiting')).toBeTruthy();
    expect(within(rows[0]!).getByText('at market')).toBeTruthy();
    expect(within(rows[1]!).getByText('placed outside the desk (TWS)')).toBeTruthy();
    expect(rows[1]!.textContent).toContain('limit');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the SPCX entry' }));
    const dialog = await screen.findByRole('dialog', { name: "Cancel order" });
    fireEvent.click(within(dialog).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(fetch.mock.calls.some(([url, init]) => url === `${API.orders}/1` && init?.method === 'DELETE')).toBe(true));
    expect(await screen.findByText('Order cancelled.')).toBeTruthy();
  });
});
