import { describe, expect, it } from 'vitest';
import type { Account, TradeSummary } from '../../../shared/schemas.ts';
import { discreetAccount, discreetBehaviour, discreetReport, discreetTrade, maskAmounts, maskHoldings } from './discreet.ts';

const FX = { EUR: 1, USD: 0.9, HKD: 0.11 };
const account = {
  mode: 'live',
  connected: true,
  baseCurrency: 'EUR',
  nav: 20_000,
  grossPositionValue: 36_000,
  dayPnl: -400,
  dayRealized: 150,
  openRiskPct: 1.2,
  marginCushion: 59,
  balances: { cash: -8_640, buyingPower: 50_000, availableFunds: 9_000, excessLiquidity: 11_800, initMargin: 9_000, maintMargin: 8_200, unrealizedPnl: -5_360, realizedPnl: 0, accruedCash: Number.NaN },
  cashByCurrency: [{ currency: 'EUR', amount: 8_005, base: 8_005 }, { currency: 'USD', amount: -18_494, base: -16_645 }],
  fxToBase: FX,
  positions: [
    { symbol: 'ALAB', currency: 'USD', qty: 200, avgCost: 224.4, marketPrice: 195.5, tracked: true },
    { symbol: 'IBKR', currency: 'USD', qty: -10, avgCost: 50, marketPrice: 45, tracked: false },
  ],
  orders: [{ id: 'o1', symbol: 'AAPL', action: 'BUY', role: 'entry', price: 150, qty: 10, ownedByDesk: true, bracket: null }],
  notices: [{ at: 1, message: 'Margin call avoided: €1,234 more in cash.' }],
  tradesToday: 2,
  observation: null,
} as unknown as Account;

describe('discreetAccount', () => {
  it('turns every amount into a share of the account and takes the quantities out, the prices kept', () => {
    const shown = discreetAccount(account);
    expect(shown).not.toHaveProperty('nav');
    expect(shown).not.toHaveProperty('grossPositionValue');
    expect(shown).not.toHaveProperty('cashByCurrency');
    expect(shown).toMatchObject({ discreet: true, mode: 'live', baseCurrency: 'EUR', exposurePct: 180, dayPnlPct: -2, dayRealizedPct: 0.75, openRiskPct: 1.2, marginCushion: 59, tradesToday: 2 });
    expect(shown.balancesPct).toMatchObject({ cash: -43.2, excessLiquidity: 59, unrealizedPnl: -26.8, accruedCash: null });
    expect(shown.cashByCurrencyPct).toEqual([{ currency: 'EUR', pct: 40.03 }, { currency: 'USD', pct: -83.22 }]);
    expect(shown.positions[0]).toEqual({ symbol: 'ALAB', currency: 'USD', tracked: true, side: 'LONG', avgCost: 224.4, marketPrice: 195.5, weightPct: 175.95, pnlPct: -12.88 });
    // A short gains when the price falls.
    expect(shown.positions[1]).toMatchObject({ side: 'SHORT', weightPct: 2.03, pnlPct: 10 });
    expect(shown.orders[0]).toEqual({ id: 'o1', symbol: 'AAPL', action: 'BUY', role: 'entry', price: 150, ownedByDesk: true, bracket: null });
    expect(shown.notices?.[0]?.message).toBe('Margin call avoided: [amount] more in cash.');
  });

  it('gives null where the account value or a price is unknown', () => {
    const unknown = discreetAccount({ ...account, nav: Number.NaN, positions: [{ symbol: 'X', currency: 'EUR', qty: 5, avgCost: Number.NaN, marketPrice: 10, tracked: true }] } as Account);
    expect(unknown.exposurePct).toBeNull();
    expect(unknown.positions[0]).toMatchObject({ weightPct: null, pnlPct: null });
  });
});

describe('discreetTrade', () => {
  const trade = { id: 't', symbol: 'AIR', currency: 'EUR', side: 'LONG', openedAt: 1, closedAt: 2, qty: 10, entryPrice: 150, exitPrice: 156, pnl: 58, commissions: 2, r: 2.9, decision: null, review: null } as TradeSummary;

  it('keeps the prices and the R, says the result in percent of the entry, drops the quantity and the commissions', () => {
    expect(discreetTrade(trade, FX)).toEqual({ id: 't', symbol: 'AIR', currency: 'EUR', side: 'LONG', openedAt: 1, closedAt: 2, entryPrice: 150, exitPrice: 156, r: 2.9, decision: null, review: null, pnlPct: 3.87 });
    expect(discreetTrade({ ...trade, currency: 'USD' }, FX).pnlPct).toBe(4.3);
  });

  it('gives no percent for an open trade or one without a recorded entry', () => {
    expect(discreetTrade({ ...trade, closedAt: null, pnl: null }, FX).pnlPct).toBeNull();
    expect(discreetTrade({ ...trade, entryPrice: null }, FX).pnlPct).toBeNull();
  });
});

describe('discreetBehaviour and discreetReport', () => {
  it('says each cut and the tails as shares of the account', () => {
    const cut = { label: 'x', trades: 2, wins: 1, pnl: 300 };
    const shown = discreetBehaviour({ holds: [cut], hours: [], days: { median: 1, max: 2, busy: cut, quiet: cut }, reentry: cut, tails: { count: 1, wins: 500, losses: -800, without: 1_000 } }, 20_000);
    expect(shown.holds[0]).toEqual({ label: 'x', trades: 2, wins: 1, pnlPct: 1.5 });
    expect(shown.days.busy.pnlPct).toBe(1.5);
    expect(shown.tails).toEqual({ count: 1, winsPct: 2.5, lossesPct: -4, withoutPct: 5 });
    expect(discreetReport({ trades: { closed: 3, wins: 2, losses: 1, pnl: -200, averageR: 0.5, worstR: -1 } }, 20_000).trades).toEqual({ closed: 3, wins: 2, losses: 1, averageR: 0.5, worstR: -1, pnlPct: -1 });
  });
});

describe('maskHoldings', () => {
  it('takes the shares held and the results out of an analysis, its prices and its indicators left', () => {
    const chart = 'RSI 62 and EMA 20 hold; support at $178.50, range $170-$180, stop 1.5 ATR below, −2 ATR from the high, €12.40 a share, BTC-USD 97,000 resistance, USD-CHF 0.8850.';
    expect(maskHoldings(chart)).toBe(chart);
    expect(maskHoldings('You hold 200 shares, +$1,234 (+2.3%), after -1 234 € in May and -CHF 1,234, +EUR500, -CNH 80 or -900 SEK in June.')).toBe(
      'You hold [quantity] shares, [amount] (+2.3%), after [amount] in May and [amount], [amount], [amount] or [amount] in June.',
    );
  });
});

describe('maskAmounts', () => {
  it('takes the amounts and the share counts out of a message, the percents and the prices by themselves left', () => {
    expect(maskAmounts('Day loss: -€1,234 (-2.3%), margin at 59%.')).toBe('Day loss: [amount] (-2.3%), margin at 59%.');
    expect(maskAmounts('ALAB: 200 shares sold, $5,700 less, or HK$12 and 3 USD.')).toBe('ALAB: [quantity] shares sold, [amount] less, or [amount] and [amount].');
    expect(maskAmounts('Price 195.50 at 16:02, stop at 194.')).toBe('Price 195.50 at 16:02, stop at 194.');
    // An account kept in pounds or francs, a stock in yen or kronor, in either language's format.
    const amounts = [-1234, 1234].flatMap((value) => ['GBP', 'CHF', 'JPY', 'SEK', 'CAD', 'AUD', 'SGD'].flatMap((currency) => ['fr', 'en'].map((locale) => new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(value))));
    expect(amounts.map((amount) => maskAmounts(`Day loss: ${amount}.`))).toEqual(amounts.map(() => 'Day loss: [amount].'));
  });
});
