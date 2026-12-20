// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { LabTrade, LabTradeStep } from '../../../shared/lab.ts';
import { planSegments } from './trade-overlay.ts';

const day = (d: number) => Date.UTC(2024, 2, d);
const evening = (d: number) => day(d) + 18 * 3_600_000;
const BARS = Array.from({ length: 20 }, (_, i) => day(i + 1));
const labels = { entry: (p: number) => `E ${p}`, level: (l: string, p: number) => `${l} ${p}`, moved: (p: number) => `→ ${p}`, undated: (l: string, p: number) => `${l}? ${p}` };
const fill = (at: number, role: 'entry' | 'stop' | 'target', close = false): LabTradeStep => ({ kind: 'fill', at, role, close, orderType: 'LMT', orderPrice: 100, qty: 10, price: 100, commission: 1, slippage: 0, gap: false, partial: false, add: false });
const trade = (steps: LabTradeStep[], plan: Partial<NonNullable<LabTrade['plan']>> = {}): LabTrade => ({
  id: 't', symbol: 'AIR', currency: 'EUR', side: 'LONG', openedAt: day(5), closedAt: day(12), qty: 10, entryPrice: 100, exitPrice: 104, pnl: 38, commissions: 2, r: 0.8, decision: null, review: null, setup: null, mistakes: [],
  bracket: 'b', exit: 'stop', closeTurn: null, risk: 50, slippage: 0, excursion: null, changesFrom: null, steps,
  plan: { placedAt: evening(4), orderType: 'LMT', entry: 100, reference: 100, qty: 10, stop: 95, stopSource: 'placed', target: 110, targetSource: 'placed', riskAsked: 1, riskPct: 0.5, riskLimit: 1, nav: 10_000, thesis: '', invalidation: '', setup: '', strategyVersion: 1, ...plan },
});
const shape = (segments: ReturnType<typeof planSegments>) => segments.map((s) => `${s.level} ${s.price} ${BARS.indexOf(s.from) + 1 || 'placed'}→${BARS.indexOf(s.to) + 1}${s.join === null ? '' : ` from ${s.join}`}${s.dotted ? ' dotted' : ''}${s.label ? ` [${s.label}]` : ''}`);

describe('a trade drawn on its chart', () => {
  it('steps the stop on the bar after each move, and ends each level where its order ended', () => {
    const steps: LabTradeStep[] = [
      fill(day(5), 'entry'),
      { kind: 'change', at: evening(7), role: 'stop', change: 'price', before: 95, after: 100, rebuilt: false },
      { kind: 'change', at: evening(9), role: 'target', change: 'cancel', before: null, after: null, rebuilt: false },
      fill(day(12), 'stop'),
    ];
    expect(shape(planSegments(trade(steps), BARS, day(20), labels))).toEqual([
      'entry 100 5→12',
      'stop 95 placed→8 [stop 95]',
      'stop 100 8→12 from 95 [→ 100]',
      'target 110 placed→10 [target 110]',
    ]);
  });

  it('draws a move the records do not date as two dotted levels, and tags the entry only when it is an average', () => {
    const steps: LabTradeStep[] = [
      fill(day(5), 'entry'),
      { ...fill(day(6), 'entry'), add: true } as LabTradeStep,
      { kind: 'change', at: null, role: 'stop', change: 'price', before: 95, after: 98, rebuilt: true },
      fill(day(12), 'target'),
    ];
    expect(shape(planSegments(trade(steps, { stopSource: 'risk' }), BARS, day(20), labels))).toEqual([
      'entry 100 5→12 [E 100]',
      'stop 95 placed→12 dotted [stop 95]',
      'stop 98 placed→12 dotted [stop? 98]',
      'target 110 placed→12 [target 110]',
    ]);
  });
});
