import { describe, expect, it } from 'vitest';
import type { Account, OpenPosition, WorkingOrder } from '../../../shared/schemas.ts';
import { DEFAULT_LIMIT_CONFIG } from '../trading/limit-store.ts';
import { activeAlerts, type Snapshot } from './alerts.ts';

const position = (symbol: string, qty: number): OpenPosition => ({ symbol, currency: 'USD', qty, avgCost: 100, marketPrice: 110, tracked: true });
const stop = (symbol: string, action: WorkingOrder['action'], qty: number): WorkingOrder => ({
  id: `${symbol}-stop`,
  symbol,
  action,
  role: 'stop',
  price: 90,
  qty,
  ownedByDesk: true,
  bracket: null,
});
const account: Account = {
  mode: 'paper',
  connected: true,
  baseCurrency: 'EUR',
  nav: 15_000,
  grossPositionValue: 0,
  dayPnl: -30,
  openRiskPct: 0,
  marginCushion: 0.45,
  fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 },
  positions: [],
  orders: [],
  tradesToday: 0,
  observation: null,
};
const snapshot = (overrides: Partial<Snapshot> = {}): Snapshot => ({
  account,
  limits: DEFAULT_LIMIT_CONFIG.limits,
  day: '3 nov. 2026',
  ...overrides,
});
const messages = (s: Snapshot) => activeAlerts(s).map((a) => a.message.replace(/\s/g, ' '));

describe('activeAlerts', () => {
  it('warns of a report within two days and of an ex-dividend tomorrow on a stock held', () => {
    const held = { ...account, positions: [position('DE', 31)], orders: [stop('DE', 'SELL', 31)] };
    const events = { DE: { nextEarnings: '2026-11-05', nextExDividend: { date: '2026-11-04', amount: 1.8 }, lastReport: null } };
    const texts = messages(snapshot({ account: held, today: '2026-11-03', events }));
    expect(texts.some((t) => t.startsWith('**DE : résultats dans 2 jours**'))).toBe(true);
    expect(texts.some((t) => t.startsWith('**DE : détachement de dividende demain**'))).toBe(true);
    expect(messages(snapshot({ account: held, today: '2026-10-20', events }))).toEqual([]);
    expect(messages(snapshot({ account: held, today: '2026-11-05', events })).some((t) => t.includes('résultats aujourd’hui'))).toBe(true);
    // Published: the outcome against the estimate, the day it comes and the one after, not later.
    const published = { DE: { nextEarnings: null, nextExDividend: null, lastReport: { date: '2026-11-05', epsActual: 2.05, epsEstimate: 1.99 } } };
    const said = messages(snapshot({ account: held, today: '2026-11-06', events: published }));
    expect(said.some((t) => t.startsWith('**DE : résultats publiés**') && t.includes('2,05 contre 1,99 attendu (+3 %)'))).toBe(true);
    expect(messages(snapshot({ account: held, today: '2026-11-08', events: published })).some((t) => t.includes('publiés'))).toBe(false);
  });

  it('stays quiet when every position is protected and every limit holds', () => {
    const protectedAccount = { ...account, positions: [position('DE', 31)], orders: [stop('DE', 'SELL', 31)] };
    expect(activeAlerts(snapshot({ account: protectedAccount }))).toEqual([]);
  });

  it('warns of a thin margin reserve and of the daily loss limit, once per day', () => {
    const strained = { ...account, marginCushion: 0.18, dayPnl: -240 };
    expect(activeAlerts(snapshot({ account: strained })).map((a) => a.key)).toEqual(['margin-low', 'day-loss:3 nov. 2026']);
    expect(messages(snapshot({ account: strained }))).toEqual([
      '**Réserve de marge basse** 18 %, sous ton minimum de 20 %.',
      '**Perte du jour atteinte** 1,6 % du capital (-240 €), ta limite est 1,5 %.',
    ]);
  });

  it('reports nothing while IBKR is out of reach', () => {
    const offline = { ...account, connected: false, marginCushion: 0.1, positions: [position('DE', 31)] };
    expect(activeAlerts(snapshot({ account: offline }))).toEqual([]);
  });
});
