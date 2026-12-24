import { describe, expect, it } from 'vitest';
import type { Plan } from '../../../shared/risk.ts';
import type { Account, LimitConfig } from '../../../shared/schemas.ts';
import { orderReadiness, simpleOrderReadiness } from './readiness.ts';

const account: Account = {
  mode: 'paper',
  connected: true,
  baseCurrency: 'EUR',
  nav: 50_000,
  grossPositionValue: 0,
  dayPnl: 0,
  tradesToday: 0,
  observation: null,
  openRiskPct: 0,
  marginCushion: 1,
  fxToBase: { EUR: 1, USD: 1, HKD: 0.11 },
  positions: [],
  orders: [],
};
const limitConfig: LimitConfig = {
  limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 },
  nearRatio: 0.9,
};
const plan: Plan = { side: 'LONG', entry: 100, stop: 98, target: 106 };
const sizing = { riskPct: 0.25, nav: 50_000, fxToBase: 1 };

const ready = (overrides: Partial<Parameters<typeof orderReadiness>[0]> = {}) =>
  orderReadiness({ symbol: 'AIR', plan, sizing, account, limitConfig, orderType: 'LMT', lastPrice: null, ...overrides });

describe('orderReadiness', () => {
  it('measures an order at the market from the last price, not from the plan\'s entry', () => {
    // Ten shares with the stop at 98: 20 € at risk from an entry at 100, 30 € from the market at 101.
    const fixed = { ...sizing, shares: 10 };
    expect(ready({ sizing: fixed }).exposure?.riskAmount).toBe(20);
    expect(ready({ sizing: fixed, orderType: 'MKT', lastPrice: 101 }).exposure?.riskAmount).toBe(30);
  });

  it('sizes each entry type by the risk from where it fills: a limit or a stop at its price, the market at the last', () => {
    // 125 € at risk (0.25 % of 50 000): 2 € a share from an entry at 100 to the stop at 98, 3 € from the market at 101.
    const qty = (orderType: 'LMT' | 'STP' | 'MKT', lastPrice: number | null, entry = 100) =>
      ready({ orderType, lastPrice, plan: { ...plan, entry } }).exposure?.qty;
    expect(qty('LMT', 101)).toBe(62);
    expect(qty('STP', 99)).toBe(62);
    expect(qty('MKT', 101)).toBe(41);
    // Without a last price, the market order is told from the plan's entry; an entry moved resizes them all.
    expect(qty('MKT', null)).toBe(62);
    expect(qty('LMT', 101, 99)).toBe(125);
    expect(qty('STP', 101, 99)).toBe(125);
  });

  it('lets a complete order within every limit through', () => {
    const result = ready();
    expect(result.blocker).toBeNull();
    expect(result.exposure?.qty).toBe(62);
  });

  it('blocks every order while IBKR is disconnected', () => {
    expect(ready({ account: { ...account, connected: false } }).blocker).toBe(
      'IBKR est déconnecté : envoi impossible tant que la connexion ne revient pas.',
    );
  });

  it('holds a new trade once the day is lost, the lock on, and says why', () => {
    const lost = { ...account, dayPnl: -800 };
    expect(ready({ account: lost }).blocker).toBeNull();
    expect(ready({ account: lost, limitConfig: { ...limitConfig, dayLock: true } }).blocker).toMatch(/^Verrou du jour \(perte du jour de 1,6\s%/);
  });

  it('names the first thing missing, in the order the trader fills the ticket', () => {
    expect(ready({ plan: null }).blocker).toBe('Pose ton plan sur le graphique.');
    expect(ready({ plan: { ...plan, stop: 101 } }).blocker).toBe("Le stop doit être sous l'entrée.");
    expect(ready({ sizing: { ...sizing, riskPct: 0.001 } }).blocker).toBe(
      'Ce risque ne couvre pas une seule action : augmente-le ou rapproche le stop.',
    );
  });

  it('asks for a size on a new order, and measures no limit before there is one', () => {
    const blank = ready({ sizing: { ...sizing, riskPct: 0 } });
    expect(blank.blocker).toBe('Choisis un risque ou un nombre d’actions.');
    expect(blank.checks).toEqual([]);
    expect(ready({ sizing: { ...sizing, riskPct: 0, shares: 10 } })).toMatchObject({ blocker: null, exposure: { qty: 10 } });
  });

  it('refuses a plan against the shares held: closing is the simple order at the market', () => {
    const long = { ...account, positions: [{ symbol: 'AIR', currency: 'EUR' as const, qty: 20, avgCost: 100, marketPrice: 104, tracked: true }] };
    expect(ready({ account: long, plan: { side: 'SHORT', entry: 100, stop: 102, target: 94 } }).blocker).toMatch(/Tu détiens 20 AIR : un trade vendeur retournerait la position/);
    expect(ready({ account: long }).blocker).toBeNull();
    const short = { ...long, positions: [{ ...long.positions[0]!, qty: -20 }] };
    expect(ready({ account: short }).blocker).toMatch(/à découvert de 20 AIR : un trade acheteur/);
  });

  it('only warns of a breach, twice past the limit too, and counts the stock already held', () => {
    // 150 shares at 100: 30 % of the capital in one stock, over the 20 % limit; 250: half of it.
    for (const riskPct of [0.6, 1]) {
      const warned = ready({ sizing: { ...sizing, riskPct } });
      expect(warned.breached).toEqual(['POSITION_PCT']);
      expect(warned.blocker).toBeNull();
    }
    // 60 shares (12 %) on top of 12 000 € of AIR held: 36 %, over the limit.
    const holding = { ...account, positions: [{ symbol: 'AIR', currency: 'EUR' as const, qty: 120, avgCost: 100, marketPrice: 100, tracked: true }] };
    expect(ready({ account: holding }).breached).toContain('POSITION_PCT');
    expect(ready().breached).not.toContain('POSITION_PCT');
  });
});

describe('simpleOrderReadiness', () => {
  const holding = { ...account, positions: [{ symbol: 'AIR', currency: 'EUR' as const, qty: 20, avgCost: 100, marketPrice: 104, tracked: true }] };
  const none = { stop: null, target: null };
  const simple = (overrides: Partial<Parameters<typeof simpleOrderReadiness>[0]> = {}) =>
    simpleOrderReadiness({ symbol: 'AIR', account: holding, action: 'SELL', orderType: 'STP', price: 100, qty: 20, legs: none, lastPrice: 104, ...overrides });

  it('refuses a quantity that is no whole number of the lots the stock trades by', () => {
    const buy = { symbol: '1810', action: 'BUY' as const, orderType: 'LMT' as const, price: 29, lastPrice: 29.7, lot: 200 };
    expect(simple({ ...buy, qty: 300 }).blocker).toBe('1810 se traite par lots de 200 actions : la quantité doit en être un multiple.');
    expect(simple({ ...buy, qty: 400 }).blocker).toBeNull();
  });

  it('refuses a sale that, with the working stop and target, would exceed the shares held', () => {
    const leg = (id: string, role: 'stop' | 'target', qty: number, bracket: string | null) => ({ id, symbol: 'AIR', action: 'SELL' as const, role, price: 100, qty, ownedByDesk: true, bracket });
    // A bracket's stop and target count once: 20 on the way out already, a limit sale of 10 makes 30 for 20 held.
    const bracketed = { ...holding, orders: [leg('s', 'stop', 20, 'b'), leg('t', 'target', 20, 'b')] };
    expect(simple({ account: bracketed, orderType: 'LMT', price: 110, qty: 10 }).blocker).toMatch(/vend déjà 20 actions : en vendre 10 de plus dépasserait les 20 détenues/);
    // A lone stop on part of the position leaves room for the rest.
    expect(simple({ account: { ...holding, orders: [leg('s', 'stop', 5, null)] }, orderType: 'MKT', price: null, qty: 15 }).blocker).toBeNull();
    // The engine's own cases pass: a market order for the whole position (the exits cancelled first), a target added to
    // a lone stop (paired with it, the rest of the bigger one alone: a target on half the position keeps the stop on all
    // of it); a second stop does not, nor a target past what the stop alone covers.
    expect(simple({ account: { ...holding, orders: [leg('s', 'stop', 20, null)] }, orderType: 'MKT', price: null }).blocker).toBeNull();
    expect(simple({ account: { ...holding, orders: [leg('s', 'stop', 20, null)] }, orderType: 'LMT', price: 110 }).blocker).toBeNull();
    expect(simple({ account: { ...holding, orders: [leg('s', 'stop', 20, null)] }, orderType: 'LMT', price: 110, qty: 10 }).blocker).toBeNull();
    expect(simple({ account: { ...holding, orders: [leg('t', 'target', 10, null)] }, orderType: 'STP', price: 99, qty: 20 }).blocker).toBeNull();
    // A stop limit wants its limit, on the side the order fills.
    expect(simple({ orderType: 'STPLMT', price: 99, limitPrice: null, qty: 20 }).blocker).toBe('Entre la limite du stop limite.');
    expect(simple({ orderType: 'STPLMT', price: 99, limitPrice: 99.5, qty: 20 }).blocker).toMatch(/sous le stop pour une vente/);
    expect(simple({ orderType: 'STPLMT', price: 99, limitPrice: 98.5, qty: 20 }).blocker).toBeNull();
    const tranches = { ...holding, orders: [leg('s1', 'stop', 10, 'p'), leg('t1', 'target', 10, 'p'), leg('s2', 'stop', 10, null)] };
    expect(simple({ account: tranches, orderType: 'LMT', price: 110, qty: 10 }).blocker).toBeNull();
    expect(simple({ account: tranches, orderType: 'LMT', price: 110, qty: 15 }).blocker).toMatch(/vend déjà 20 actions : en vendre 15 de plus dépasserait les 20 détenues/);
    // A stop left alone by its bracket (its target cancelled) is a lone exit too.
    expect(simple({ account: { ...holding, orders: [leg('s', 'stop', 20, 'b')] }, orderType: 'LMT', price: 110 }).blocker).toBeNull();
    expect(simple({ account: { ...holding, orders: [leg('s', 'stop', 20, null)] }, orderType: 'STP', price: 99 }).blocker).toMatch(/vente à découvert/);
  });

  it("says IBKR's rules on a cryptocurrency: no stop order, no legs, a market buy for an amount", () => {
    const btc = (overrides: Partial<Parameters<typeof simpleOrderReadiness>[0]> = {}) =>
      simpleOrderReadiness({ symbol: 'BTC.USD', account: holding, action: 'BUY', orderType: 'MKT', price: null, qty: 0.001, legs: none, lastPrice: 95_000, cashQty: 95, ...overrides });
    expect(btc().blocker).toBeNull();
    expect(btc({ orderType: 'STP', price: 90_000 }).blocker).toMatch(/pas de stop sur une cryptomonnaie/);
    expect(btc({ orderType: 'LMT', price: 90_000, legs: { stop: 80_000, target: null } }).blocker).toMatch(/ni stop ni objectif/);
    expect(btc({ cashQty: null, qty: null }).blocker).toMatch(/pour un montant/);
    expect(btc({ action: 'SELL', cashQty: null, qty: 0.0005 }).blocker).toBeNull();
  });

  it('lets a stop under the price close the long, and names what is missing first', () => {
    expect(simple()).toMatchObject({ closes: true, blocker: null });
    expect(simple({ price: null }).blocker).toBe("Pas encore de cours : entre le prix de l'ordre.");
    expect(simple({ qty: null }).blocker).toBe("Entre le nombre d'actions.");
    expect(simple({ orderType: 'MKT', price: null, lastPrice: null }).blocker).toBe('Pas encore de cours : un ordre au marché partirait à l’aveugle.');
    expect(simple({ account: { ...holding, connected: false } }).blocker).toMatch(/déconnecté/);
  });

  it('refuses an exit the market would fill at once, and a stop entry past the price', () => {
    expect(simple({ price: 105 }).blocker).toMatch(/Ce stop se déclencherait tout de suite/);
    expect(simple({ orderType: 'LMT', price: 103 }).blocker).toMatch(/objectif s'exécuterait tout de suite/);
    expect(simple({ orderType: 'LMT', price: 106 }).blocker).toBeNull();
    // Past the position, the order opens a short: a sell stop above the price is then an entry past it.
    expect(simple({ qty: 30, price: 105 })).toMatchObject({ closes: false });
    expect(simple({ qty: 30, price: 105 }).blocker).toMatch(/Une vente stop au-dessus du cours partirait tout de suite/);
  });

  it('keeps the attached legs on the right side of the fill, and drops them on an exit', () => {
    const legs = { stop: 98, target: 110 };
    expect(simple({ account, action: 'BUY', orderType: 'MKT', price: null, legs })).toMatchObject({ closes: false, stop: 98, target: 110, blocker: null });
    expect(simple({ account, action: 'BUY', orderType: 'MKT', price: null, legs: { stop: 105, target: null } }).blocker).toBe("Le stop doit être sous l'entrée.");
    expect(simple({ legs })).toMatchObject({ closes: true, stop: null, target: null, blocker: null });
  });
});
