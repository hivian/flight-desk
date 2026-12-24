import { describe, expect, it } from 'vitest';
import { behaviourOf, tradeCautions, winRate, type ClosedTrade } from './behaviour.ts';
import { addDays, deskTime } from './time.ts';

const MIN = 60_000;
const trade = (symbol: string, openedAt: number, minutes: number, pnl: number): ClosedTrade => ({ symbol, openedAt, closedAt: openedAt + minutes * MIN, pnl });
const noon = deskTime('2026-11-18', 12);

describe('behaviour', () => {
  it('cuts the trades by time held, hour, day, re-entry and tails', () => {
    const trades = [
      trade('AIR', noon, 5, -10), // closed 12:05
      trade('AIR', noon + 10 * MIN, 30, 20), // opened 12:10, 5 min after the loss: a re-entry
      trade('TTE', noon + 60 * MIN, 3 * 24 * 60, 100), // 13:00, held 3 days
      trade('TTE', deskTime('2026-11-19', 15), 200, -50), // another day
    ];
    const b = behaviourOf(trades);
    expect(b.holds.map((c) => [c.label, c.trades, c.pnl])).toEqual([['< 15 min', 1, -10], ['15 min – 2 h', 1, 20], ['2 h – 1 j', 1, -50], ['1 – 5 j', 1, 100], ['> 5 j', 0, 0]]);
    expect(b.hours.map((c) => [c.label, c.trades])).toEqual([['12', 2], ['13', 1], ['15', 1]]);
    expect(b.days).toMatchObject({ median: 3, max: 3 });
    expect(b.days.quiet.trades).toBe(4);
    expect(b.reentry).toMatchObject({ trades: 1, wins: 1, pnl: 20 });
    expect(b.tails).toEqual({ count: 1, wins: 100, losses: -50, without: 110 });
    expect(winRate(b.reentry)).toBe(1);
  });

  it('warns before a re-entry right after a loss, and on an hour the record trails at', () => {
    const now = noon + 8 * MIN;
    expect(tradeCautions([trade('AIR', noon, 5, -10)], 'AIR', now)).toEqual(['AIR : perte soldée il y a 3 min. Attends une nouvelle raison d’entrer.']);
    expect(tradeCautions([trade('AIR', noon, 5, -10)], 'TTE', now)).toEqual([]);
    // Thirty losing trades at noon over as many days, thirty winners at 15 h: noon trails.
    const record = Array.from({ length: 30 }, (_, i) => [trade('X', deskTime(addDays('2026-10-01', i), 12), 10, -1), trade('X', deskTime(addDays('2026-10-01', i), 15), 10, 1)]).flat();
    expect(tradeCautions(record, 'Y', noon)).toEqual(['Entrée à 12 h : 0 % de réussite sur 30 de tes trades, contre 50 % sur l’ensemble.']);
    expect(tradeCautions(record, 'Y', deskTime('2026-11-18', 15))).toEqual([]);
  });
});

describe('behaviour, at its edges', () => {
  it('measures nothing from no trade: every bucket empty, no hour, no tail', () => {
    const b = behaviourOf([]);
    expect(b.holds.map((c) => c.trades)).toEqual([0, 0, 0, 0, 0]);
    expect(b.hours).toEqual([]);
    expect(b.days).toMatchObject({ median: 0, max: 0, busy: { trades: 0, pnl: 0 }, quiet: { trades: 0, pnl: 0 } });
    expect(b.reentry).toMatchObject({ trades: 0, wins: 0, pnl: 0 });
    expect(b.tails).toEqual({ count: 0, wins: 0, losses: 0, without: 0 });
    expect(winRate(b.reentry)).toBeNull();
  });

  it('puts a trade held exactly a bucket’s length in the next bucket', () => {
    const DAY = 24 * 60;
    const b = behaviourOf([trade('A', noon, 15, 1), trade('B', noon, 120, 1), trade('C', noon, DAY, 1), trade('D', noon, 5 * DAY, 1), trade('E', noon, 14, 1)]);
    expect(b.holds.map((c) => c.trades)).toEqual([1, 1, 1, 1, 1]);
  });

  it('takes the upper median of an even number of days, and tells a busy day from a quiet one', () => {
    // Four days of 1, 2, 3 and 10 trades.
    const trades = [1, 2, 3, 10].flatMap((count, d) => Array.from({ length: count }, (_, i) => trade('X', deskTime(addDays('2026-11-02', d), 10) + i * MIN, 1, i % 2 ? 1 : -1)));
    const b = behaviourOf(trades);
    expect(b.days.median).toBe(3);
    expect(b.days.max).toBe(10);
    expect(b.days.busy.trades).toBe(10);
    expect(b.days.quiet.trades).toBe(6);
    expect(b.days.busy.label).toBe('Journées à {count} trades et plus');
  });

  it('weighs the five percent largest wins and losses, one trade at least, and the result without the losses', () => {
    const trades = Array.from({ length: 40 }, (_, i) => trade('X', noon + i * MIN, 1, i - 20));
    const b = behaviourOf(trades);
    expect(b.tails.count).toBe(2);
    expect(b.tails.wins).toBe(19 + 18);
    expect(b.tails.losses).toBe(-20 - 19);
    expect(b.tails.without).toBe(trades.reduce((s, t) => s + t.pnl, 0) - b.tails.losses);
  });

  it('counts a re-entry after a loss alone, on the same stock, within fifteen minutes, once the loss is closed', () => {
    const loss = trade('AIR', noon, 5, -10);
    const win = trade('TTE', noon, 5, 10);
    const reentry = (symbol: string, minutesAfterClose: number) => trade(symbol, noon + (5 + minutesAfterClose) * MIN, 1, 1);
    expect(behaviourOf([loss, reentry('AIR', 14)]).reentry.trades).toBe(1);
    expect(behaviourOf([loss, reentry('AIR', 15)]).reentry.trades).toBe(0);
    expect(behaviourOf([loss, reentry('TTE', 1)]).reentry.trades).toBe(0);
    expect(behaviourOf([win, reentry('TTE', 1)]).reentry.trades).toBe(0);
    // Opened while the loss was still running: not a re-entry.
    expect(behaviourOf([loss, trade('AIR', noon + 2 * MIN, 1, 1)]).reentry.trades).toBe(0);
  });

  it('says how the re-entries fared once thirty of them are on record, and counts a minute at least', () => {
    // Thirty days: a loss at 10:00 closed 10:05, a re-entry at 10:08, winning every other day.
    const record = Array.from({ length: 30 }, (_, i) => {
      const at = deskTime(addDays('2026-09-01', i), 10);
      return [trade('AIR', at, 5, -10), trade('AIR', at + 8 * MIN, 10, i % 2 === 0 ? 5 : -5)];
    }).flat();
    const lastLoss = deskTime(addDays('2026-09-01', 29), 10) + 18 * MIN;
    expect(tradeCautions(record, 'AIR', lastLoss + 2 * MIN)).toEqual(['AIR : perte soldée il y a 2 min. Tes rentrées sous 15 min gagnent 50 % du temps, sur 30 trades.']);
    expect(tradeCautions(record, 'AIR', lastLoss + 10_000)).toEqual(['AIR : perte soldée il y a 1 min. Tes rentrées sous 15 min gagnent 50 % du temps, sur 30 trades.']);
    expect(tradeCautions(record, 'AIR', lastLoss + 15 * MIN)).toEqual([]);
  });

  it('warns on an hour only from thirty trades at it, and only when its rate trails the whole by a tenth', () => {
    const at = (day: number, hour: number) => deskTime(addDays('2026-10-01', day), hour);
    // Twenty-nine at noon, all lost: too few to say.
    const few = Array.from({ length: 29 }, (_, i) => [trade('X', at(i, 12), 10, -1), trade('X', at(i, 15), 10, 1)]).flat();
    expect(tradeCautions(few, 'Y', noon)).toEqual([]);
    // Thirty at noon winning 45 %, thirty at 15 h winning 55 %: half in all, noon within a tenth.
    const close = Array.from({ length: 30 }, (_, i) => [trade('X', at(i, 12), 10, i < 14 ? 1 : -1), trade('X', at(i, 15), 10, i < 16 ? 1 : -1)]).flat();
    expect(tradeCautions(close, 'Y', noon)).toEqual([]);
    // Noon winning 40 %: a tenth under the half.
    const trailing = Array.from({ length: 30 }, (_, i) => [trade('X', at(i, 12), 10, i < 12 ? 1 : -1), trade('X', at(i, 15), 10, i < 18 ? 1 : -1)]).flat();
    expect(tradeCautions(trailing, 'Y', noon)).toEqual(['Entrée à 12 h : 40 % de réussite sur 30 de tes trades, contre 50 % sur l’ensemble.']);
  });
});
