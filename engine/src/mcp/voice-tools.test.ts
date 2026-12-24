import { describe, expect, it } from 'vitest';
import type { DeskCommand, VoiceEvent } from '../../../shared/desk-voice.ts';
import type { Account, Instrument, Watchlist, WorkingOrder } from '../../../shared/schemas.ts';
import { createDeskVoice } from '../voice/desk-voice.ts';
import { fakeServer } from './fake-mcp-server.ts';
import { registerVoiceTools, type VoiceDesk } from './voice-tools.ts';

const nvidia = { symbol: 'NVDA', name: 'Nvidia', currency: 'USD', exchange: 'NASDAQ', isin: null, minTick: 0.01, tickBands: [], quotes: 'realtime' } satisfies Instrument;
const apple = { ...nvidia, symbol: 'AAPL', name: 'Apple' } satisfies Instrument;
const order = (patch: Partial<WorkingOrder>): WorkingOrder => ({ id: 'o-1', symbol: 'AAPL', action: 'SELL', role: 'stop', price: 178, qty: 20, ownedByDesk: true, bracket: 'b-1', ...patch });
// 50 000 € of capital, the dollar at 0.90 €: 0.5 % of risk is 250 €.
const account = (patch: Partial<Account> = {}) =>
  ({ nav: 50_000, fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, baseCurrency: 'EUR', positions: [{ symbol: 'AAPL', currency: 'USD', qty: 30, avgCost: 180, marketPrice: 187 }], orders: [order({}), order({ id: 'o-2', role: 'target', price: 196 }), order({ id: 'o-tws', symbol: 'NVDA', ownedByDesk: false })], ...patch }) as unknown as Account;
const lists: Watchlist[] = [{ id: 'list-tech', name: 'US tech', symbols: ['NVDA', 'AAPL'], rows: [] }, { id: 'list-eu', name: 'Energy', symbols: [], rows: [] }];

// A desk whose page talks (or not): the commands it would get, as the live stream carries them.
function desk({ talking = true, patch = {} }: { talking?: boolean; patch?: Partial<VoiceDesk> } = {}) {
  const events: VoiceEvent[] = [];
  const voice = createDeskVoice((event) => events.push(event));
  if (talking) voice.begin('page-1', 'the trader’s words');
  const { server, call, rejects } = fakeServer();
  registerVoiceTools(server, { voice, instruments: () => [nvidia, apple], account: () => account(), watchlists: () => lists, lastPrice: async () => 115, ...patch });
  const commands = () => events.flatMap((event): DeskCommand[] => (event.kind === 'command' ? [event.command] : []));
  const shown = () => events.flatMap((event) => (event.kind === 'command' ? [event.text] : []));
  return { call, rejects, commands, shown };
}

describe('the voice tools out of a conversation', () => {
  it('refuse every command when no page talks with Hermes', async () => {
    const { call, commands } = desk({ talking: false });
    expect(await call('show_on_desk', { symbol: 'NVDA' })).toEqual({ error: expect.stringContaining('These tools only work during a conversation at the desk: no page is talking with you right now.') });
    expect(await call('prepare_order', { symbol: 'NVDA', side: 'buy', entry: 112, stop: 108, target: 125 })).toEqual({ error: expect.stringContaining('These tools only work during a conversation at the desk: no page is talking with you right now.') });
    expect(commands()).toEqual([]);
  });
});

describe('show_on_desk', () => {
  it('brings a stock on its unit of time to the chart', async () => {
    const { call, commands, shown } = desk();
    expect(await call('show_on_desk', { symbol: 'NVDA', period: '15m' })).toMatchObject({ symbol: 'NVDA', period: '15m', shown: 'NVDA · 15m' });
    expect(commands()).toEqual([{ kind: 'show', symbol: 'NVDA', period: '15m', view: 'chart' }]);
    expect(shown()).toEqual(['NVDA · 15m']);
  });

  it('names the pages as the trader does, and finds a watchlist by its name said, case and accents aside', async () => {
    const { call, commands } = desk();
    await call('show_on_desk', { page: 'performance' });
    await call('show_on_desk', { watchlist: 'ENERGY' });
    expect(commands()).toEqual([
      { kind: 'show', view: 'analysis' },
      { kind: 'show', watchlist: 'list-eu' },
    ]);
  });

  it('refuses a stock the desk does not follow, a list it does not have, and nothing at all', async () => {
    const { call, commands } = desk();
    expect(await call('show_on_desk', { symbol: 'TSLA' })).toEqual({ error: expect.stringContaining('TSLA') });
    expect(await call('show_on_desk', { watchlist: 'Crypto' })).toEqual({ error: expect.stringContaining('US tech, Energy') });
    expect(await call('show_on_desk', {})).toHaveProperty('error');
    expect(commands()).toEqual([]);
  });
});

describe('set_indicators', () => {
  it('adds and takes off indicators by the chart’s names, and knows no others', async () => {
    const { call, rejects, commands, shown } = desk();
    await call('set_indicators', { add: ['RSI'], remove: ['BOLL'] });
    expect(commands()).toEqual([{ kind: 'indicators', add: ['RSI'], remove: ['BOLL'] }]);
    expect(shown()).toEqual(['+ RSI · − BOLL']);
    rejects('set_indicators', { add: ['Ichimoku'] });
  });
});

describe('prepare_order', () => {
  it('prepares a trade sized by the risk, and says the size and the risk to read aloud: nothing is sent', async () => {
    const { call, commands } = desk();
    // 4 $ of risk a share is 3.60 €: 250 € pays 69 shares.
    const answer = await call('prepare_order', { symbol: 'NVDA', side: 'buy', entry: 112, stop: 108, target: 125 });
    expect(answer).toMatchObject({ prepared: 'trade', qty: 69, riskAmount: 248, currency: 'EUR', note: expect.stringContaining("Nothing is sent: the ticket is open on the desk, the trader checks it and sends it.") });
    expect(commands()).toEqual([{ kind: 'plan', symbol: 'NVDA', side: 'LONG', entry: 112, stop: 108, target: 125, riskPct: 0.5, thesis: 'Prepared by voice with Hermes.' }]);
  });

  it('sizes by the shares named, starts at the last price without an entry, and keeps the trader’s reason', async () => {
    const { call, commands } = desk();
    await call('prepare_order', { symbol: 'NVDA', side: 'sell', stop: 120, target: 100, shares: 10, thesis: 'Rejection at the 50-day average' });
    expect(commands()).toEqual([{ kind: 'plan', symbol: 'NVDA', side: 'SHORT', entry: 115, stop: 120, target: 100, riskPct: 0.5, shares: 10, thesis: 'Rejection at the 50-day average' }]);
  });

  it('refuses a stop on the wrong side, a stop without a target, and a stop too close for a single share', async () => {
    const { call, commands } = desk();
    expect(await call('prepare_order', { symbol: 'NVDA', side: 'buy', entry: 112, stop: 115, target: 125 })).toEqual({ error: "The stop must be below the entry." });
    expect(await call('prepare_order', { symbol: 'NVDA', side: 'buy', entry: 112, stop: 108 })).toHaveProperty('error');
    expect(await call('prepare_order', { symbol: 'NVDA', side: 'buy', entry: 112, stop: 10, target: 125, riskPct: 0.05 })).toEqual({ error: expect.stringContaining('does not pay for a single share') });
    expect(commands()).toEqual([]);
  });

  it('prepares an order alone with its shares, at the market without a price, and asks the shares otherwise', async () => {
    const { call, commands } = desk();
    expect(await call('prepare_order', { symbol: 'AAPL', side: 'buy' })).toEqual({ error: expect.stringContaining('number of shares') });
    await call('prepare_order', { symbol: 'AAPL', side: 'buy', shares: 10 });
    await call('prepare_order', { symbol: 'AAPL', side: 'buy', shares: 10, entry: 185.004 });
    expect(commands()).toEqual([
      { kind: 'order', symbol: 'AAPL', side: 'LONG', orderType: 'MKT', price: null, qty: 10 },
      { kind: 'order', symbol: 'AAPL', side: 'LONG', orderType: 'LMT', price: 185, qty: 10 },
    ]);
  });
});

describe('prepare_exit', () => {
  it('prepares the sale of a quarter of a long position at the market, in whole shares, beside its stop and target', async () => {
    const { call, commands, shown } = desk();
    // 7.5 shares rounded to 8; with the 20 the stop and target sell (one bracket, counted once), 28 of the 30 held.
    expect(await call('prepare_exit', { symbol: 'AAPL', fraction: 0.25 })).toMatchObject({ prepared: 'exit', qty: 8, held: 30 });
    expect(commands()).toEqual([{ kind: 'order', symbol: 'AAPL', side: 'SHORT', orderType: 'MKT', price: null, qty: 8 }]);
    expect(shown()[0]).toContain('8 AAPL out of 30');
  });

  it('warns when the stop and target at work leave no room for a part, and not for the whole at the market', async () => {
    const { call, shown } = desk({ patch: { account: () => account({ positions: [{ symbol: 'AAPL', currency: 'USD', qty: 20, avgCost: 180, marketPrice: 187 }] as Account['positions'] }) } });
    expect(await call('prepare_exit', { symbol: 'AAPL', fraction: 0.5 })).toMatchObject({ qty: 10, blocked: expect.stringContaining('cancel those orders') });
    expect(await call('prepare_exit', { symbol: 'AAPL' })).not.toHaveProperty('blocked');
    expect(shown()[0]).toContain('already cover 20 shares');
  });

  it('refuses a stock not held', async () => {
    const { call } = desk();
    expect(await call('prepare_exit', { symbol: 'NVDA' })).toEqual({ error: 'No position on NVDA.' });
  });
});

describe('prepare_order_change and prepare_cancel', () => {
  it('finds the desk’s order by its stock and level, and prepares its new price on the tick', async () => {
    const { call, commands } = desk();
    expect(await call('prepare_order_change', { symbol: 'AAPL', level: 'stop', price: 182.004 })).toMatchObject({ prepared: 'change', orderId: 'o-1', from: 178, to: 182 });
    expect(commands()).toEqual([{ kind: 'move', symbol: 'AAPL', orderId: 'o-1', price: 182 }]);
  });

  it('asks which when several match, and never touches an order placed outside the desk', async () => {
    const { call, commands } = desk();
    expect(await call('prepare_cancel', { symbol: 'AAPL' })).toEqual({ error: expect.stringContaining('o-1') });
    expect(await call('prepare_cancel', { symbol: 'NVDA' })).toEqual({ error: expect.stringContaining('No working order') });
    await call('prepare_cancel', { orderId: 'o-2' });
    expect(commands()).toEqual([{ kind: 'cancel', symbol: 'AAPL', orderId: 'o-2' }]);
  });
});
