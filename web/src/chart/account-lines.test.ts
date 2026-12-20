import { describe, expect, it } from 'vitest';
import type { OpenPosition, PriceAlert, WorkingOrder } from '../../../shared/schemas.ts';
import { accountLines, orderPreview, positionPnlLabel } from './account-lines.ts';

const longAapl: OpenPosition = { symbol: 'AAPL', currency: 'USD', qty: 20, avgCost: 182.4, marketPrice: 185, tracked: true };
const order = (overrides: Partial<WorkingOrder>): WorkingOrder => ({
  bracket: null,
  id: '1',
  symbol: 'AAPL',
  action: 'SELL',
  role: 'stop',
  price: 178,
  qty: 20,
  ownedByDesk: false,
  ...overrides,
});
const lines = (positions: OpenPosition[], orders: WorkingOrder[], lastPrice: number | null = null) =>
  accountLines({
    symbol: 'AAPL',
    account: { positions, orders, fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, baseCurrency: 'EUR' },
    lastPrice,
    tickOf: () => 0.01,
  }).map((line) => ({ ...line, label: plain(line.label), pnl: line.pnl && { ...line.pnl, text: plain(line.pnl.text) } }));
const plain = (text: string) => text.replace(/\s/g, ' ');

describe('accountLines', () => {
  it('marks the position at its average cost with its size and its P&L at the live price, in base currency', () => {
    expect(lines([longAapl], [], 189.5)[0]).toMatchObject({
      kind: 'position',
      closable: true,
      price: 182.4,
      priceText: '182,40',
      label: '▲ Long 20',
      pnl: { text: '+128 €', gain: true },
    });
  });

  it('falls back on the broker price and reads a short position the other way', () => {
    const shortAapl = { ...longAapl, qty: -30, avgCost: 180, marketPrice: 181 };
    expect(lines([shortAapl], [])[0]).toMatchObject({ label: '▼ Short 30', pnl: { text: '-27 €', gain: false } });
  });

  it('labels stops, targets and pending entries with their share count only', () => {
    const result = lines(
      [longAapl],
      [order({ qty: 30 }), order({ id: '2', role: 'target', price: 196 }), order({ id: '3', role: 'entry', action: 'BUY', price: 170, qty: 5 })],
    );
    expect(result.slice(1)).toEqual([
      { id: 'order-1', kind: 'stop', price: 178, priceText: '178,00', label: 'Stop 30', pnl: null, orderId: '1', editable: false, drafted: false, closable: false, preview: null, alertId: null },
      { id: 'order-2', kind: 'target', price: 196, priceText: '196,00', label: 'Objectif 20', pnl: null, orderId: '2', editable: false, drafted: false, closable: false, preview: null, alertId: null },
      { id: 'order-3', kind: 'entry', price: 170, priceText: '170,00', label: 'Achat 5', pnl: null, orderId: '3', editable: false, drafted: false, closable: false, preview: null, alertId: null },
    ]);
  });

  it('draws a trailing stop at the level IBKR has moved it to, labelled as trailing', () => {
    expect(lines([longAapl], [order({ price: 183.6, trail: { unit: 'percent', value: 2 } })])[1]).toMatchObject({ kind: 'stop', price: 183.6, label: 'Stop suiveur 20' });
  });

  it('lets only the desk orders be dragged, and draws a dragged order at its draft price', () => {
    const [own] = accountLines({
      symbol: 'AAPL',
      account: { positions: [], orders: [order({ ownedByDesk: true })], fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, baseCurrency: 'EUR' },
      lastPrice: null,
      tickOf: () => 0.01,
      drafts: { '1': 176.5 },
    });
    expect(own).toMatchObject({ editable: true, drafted: true, price: 176.5, priceText: '176,50' });
  });

  it('draws the order being written as the dashed line it will become: a stop or a target against the position, else an entry', () => {
    expect(orderPreview({ side: 'SHORT', orderType: 'STP', price: 178, held: 20 })).toEqual({ leg: 'order', kind: 'stop', price: 178, label: 'Vente stop' });
    expect(orderPreview({ side: 'SHORT', orderType: 'LMT', price: 196, held: 20 })).toEqual({ leg: 'order', kind: 'target', price: 196, label: 'Vente limite' });
    expect(orderPreview({ side: 'LONG', orderType: 'STP', price: 190, held: 20 })).toMatchObject({ kind: 'entry', label: 'Achat stop' });
    const [, line] = accountLines({
      symbol: 'AAPL',
      account: { positions: [longAapl], orders: [], fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, baseCurrency: 'EUR' },
      lastPrice: null,
      tickOf: () => 0.01,
      previews: [orderPreview({ side: 'SHORT', orderType: 'STP', price: 178, held: 20 })],
    });
    expect(line).toMatchObject({ id: 'preview-order', kind: 'stop', priceText: '178,00', label: 'Vente stop', editable: true, preview: 'order' });
  });

  it('ignores the orders of other stocks', () => {
    expect(lines([], [order({ symbol: 'MSFT' })])).toEqual([]);
  });

  it("draws the chart's price alerts, each dragged to move it, and leaves the other stocks' ones", () => {
    const alert = (id: string, symbol: string, price: number, closeUnit: PriceAlert['closeUnit'] = null): PriceAlert => ({ id, symbol, currency: 'USD', price, direction: 'above', note: null, repeat: false, closeUnit, createdAt: 1, triggeredAt: null, triggeredPrice: null });
    const drawn = accountLines({
      symbol: 'AAPL',
      account: { positions: [], orders: [], fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, baseCurrency: 'EUR' },
      lastPrice: 185,
      tickOf: () => 0.01,
      alerts: [alert('a', 'AAPL', 190.5), alert('b', 'MSFT', 400), alert('c', 'AAPL', 192, '1h')],
    });
    expect(drawn).toEqual([
      { id: 'alert-a', kind: 'alert', price: 190.5, priceText: '190,50', label: 'Alerte', pnl: null, orderId: null, editable: true, drafted: false, closable: false, preview: null, alertId: 'a' },
      // One on a bar's close says its unit.
      expect.objectContaining({ id: 'alert-c', label: 'Alerte, clôture 1 h' }),
    ]);
  });
});

describe('positionPnlLabel', () => {
  it('gives the amount and the percentage for the symbol list', () => {
    expect(positionPnlLabel(longAapl, 189.5, { fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, baseCurrency: 'EUR' })).toEqual({
      text: expect.stringMatching(/^\+128\s€\s+\+3,9\s%$/),
      gain: true,
    });
  });
});
