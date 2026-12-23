import { describe, expect, it } from 'vitest';
import type { Account, Check, CoachingKind, CoachingNote, Limits, TradeSummary, TradingRule } from '../../../shared/schemas.ts';
import { DAY_MS, MINUTE_MS } from '../../../shared/time.ts';
import { traderRecord, type RecordSources } from './trader-record.ts';

// 2 Nov 2026, 15:00 UTC: 16:00 in Paris.
const NOW = Date.UTC(2026, 10, 2, 15);
const trade = (patch: Partial<TradeSummary>): TradeSummary =>
  ({ id: 't', symbol: 'AMD', openedAt: NOW - DAY_MS, closedAt: NOW - DAY_MS + MINUTE_MS, pnl: 50, r: 1, mistakes: [], ...patch }) as TradeSummary;
const note = (kind: CoachingKind, body: string): CoachingNote => ({ id: 1, kind, body, writtenAt: NOW, symbol: null });
const rule = (text: string, patch: Partial<TradingRule> = {}): TradingRule => ({ id: text, text, reason: null, author: 'trader', status: 'adopted', proposedAt: 0, decidedAt: 0, judged: 0, broken: 0, ...patch });
const order = (submittedAt: number, state: Check['state']) => ({ submittedAt, checks: [{ kind: 'TRADES_PER_DAY', measured: 5, limit: 4, state }] as Check[] });

const recordOf = (patch: Partial<RecordSources> & { notes?: CoachingNote[] } = {}, symbol = 'NVDA') =>
  traderRecord(
    {
      trades: () => [],
      account: () => ({ tradesToday: 0, dayPnl: 0, nav: 100_000 }) as Account,
      limits: () => ({ TRADES_PER_DAY: 4, DAY_LOSS_PCT: 1.5 }) as Limits,
      ordersSince: () => [],
      coaching: { ofKind: (kind, limit) => (patch.notes ?? []).filter((n) => n.kind === kind).slice(0, limit) },
      rules: { all: () => [] },
      mistakes: () => [{ id: 'fomo', name: 'FOMO', retired: false }],
      discreet: () => false,
      now: () => NOW,
      ...patch,
    },
    symbol,
  );

describe("the trader's record given to Hermes", () => {
  it('holds his rules, each review by its error and the point to work on, his mistakes, his orders past a limit and his day', () => {
    const lost = trade({ symbol: 'AMD', openedAt: NOW - 40 * MINUTE_MS, closedAt: NOW - 12 * MINUTE_MS, pnl: -900, r: -1, mistakes: ['fomo'] });
    const record = recordOf({
      trades: () => [lost, trade({ symbol: 'AIR', mistakes: ['fomo'], pnl: -10, r: null }), trade({ closedAt: null, pnl: null }), trade({ test: true, pnl: -1, mistakes: ['fomo'] })],
      account: () => ({ tradesToday: 3, dayPnl: -900, nav: 100_000 }) as Account,
      ordersSince: () => [order(NOW - 5 * MINUTE_MS, 'breached'), order(NOW - 60 * MINUTE_MS, 'breached'), order(NOW, 'ok')],
      rules: { all: () => [rule('Pas de trade 15 min après une perte', { judged: 5, broken: 2 }), rule('Une autre', { status: 'proposed' })] },
      notes: [
        note('weekly', '**Semaine du 26 oct. : 7 trades**\n\nTrades : 3 suivis.\nErreur dominante : sortir avant le stop, 4 trades sur 7.\nÀ travailler : ne sortir qu’au stop.'),
        note('review', `# Bilan\n\nLes chiffres\n42 ordres envoyés, 9 au-delà d’une limite, tous l’après-midi d’une perte.\nÀ travailler en premier : le nombre de trades.`),
        note('signal', 'Signal du jour'),
      ],
    });
    expect(record).toContain('Rules he adopted: « Pas de trade 15 min après une perte » (broken on 2 of 5 trades judged)');
    expect(record).not.toContain('Une autre');
    expect(record).toContain('- Semaine du 26 oct. : 7 trades / Erreur dominante : sortir avant le stop, 4 trades sur 7. / À travailler : ne sortir qu’au stop.');
    expect(record).toContain("Month's review: Bilan / 42 ordres envoyés, 9 au-delà d’une limite, tous l’après-midi d’une perte. / À travailler en premier : le nombre de trades.");
    expect(record).not.toContain('Signal du jour');
    // The desk's own test trades are not the trader's.
    expect(record).toContain('Mistakes he tagged, last 90 days: FOMO, 2 trades, -1.0 R.');
    // The order sent an hour ago came before the loss.
    expect(record).toContain('Last 30 days: 3 orders sent, 2 past a limit, 1 of them the same day after a loss.');
    expect(record).toContain('Today: 3 of the 4 trades a day his limit allows; 1 trade closed, 1 lost; the last loss 12 minutes ago, on AMD, -1.0 R; the day at -0.9 % of the account, his limit -1.5 %.');
    // No amount of money anywhere: only counts, R and percents.
    expect(record).not.toMatch(/900|€|\$/);
  });

  it('adds the ticket’s own warning on the stock in front of him, and only on that one', () => {
    const lost = trade({ symbol: 'AMD', closedAt: NOW - 5 * MINUTE_MS, pnl: -900 });
    expect(recordOf({ trades: () => [lost] }, 'AMD')).toContain('The ticket warns him: AMD : perte soldée il y a 5 min.');
    expect(recordOf({ trades: () => [lost] }, 'NVDA')).not.toContain('The ticket warns him');
  });

  it('says what is not there rather than leave it out, and reads no day on an account not yet known', () => {
    const record = recordOf({ account: () => ({ tradesToday: 0, dayPnl: Number.NaN, nav: Number.NaN }) as Account });
    expect(record).toContain('He has adopted no rule.');
    expect(record).toContain('No weekly review yet.');
    expect(record).toContain('No mistake tagged in the last 90 days.');
    expect(record).toContain('Last 30 days: 0 orders sent, 0 past a limit.');
    expect(record).toMatch(/Today: 0 of the 4 trades a day his limit allows; 0 trades closed, 0 lost\.$/);
  });

  it('cuts a long line, and takes the amounts out of the reviews in discreet mode', () => {
    const notes = [note('weekly', `Semaine\nErreur dominante : 1 234 € perdus sur 200 actions. ${'mot '.repeat(200)}\nÀ travailler : le stop.`)];
    expect(recordOf({ notes })).toContain('1 234 €');
    const discreet = recordOf({ notes, discreet: () => true });
    expect(discreet).toContain('[montant] perdus sur [quantité] actions');
    expect(discreet).not.toContain('1 234');
    expect(Math.max(...discreet.split('\n').map((line) => line.length))).toBeLessThan(400);
  });
});
