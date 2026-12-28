import { describe, expect, it } from 'vitest';
import type { Account, ChartAnalysis, Check, CoachingKind, CoachingNote, Limits, TradeSummary, TradingRule } from '../../../shared/schemas.ts';
import { DAY_MS, MINUTE_MS } from '../../../shared/time.ts';
import { analysisTold, traderRecord, type RecordSources } from './trader-record.ts';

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
      rules: { all: () => [rule('No trade within 15 min of a loss', { judged: 5, broken: 2 }), rule('Another one', { status: 'proposed' })] },
      notes: [
        note('weekly', '**Week of Oct 26: 7 trades**\n\nTrades: 3 followed.\nDominant error: out before the stop, 4 trades of 7.\nTo work on: leave at the stop only.'),
        note('review', `# Review\n\nThe figures\n42 orders sent, 9 past a limit, all of them the afternoon of a loss.\nTo work on first: the number of trades.`),
        note('signal', 'Daily signal'),
      ],
    });
    expect(record).toContain('Rules he adopted: "No trade within 15 min of a loss" (broken on 2 of 5 trades judged)');
    expect(record).not.toContain('Another one');
    expect(record).toContain('- Week of Oct 26: 7 trades / Dominant error: out before the stop, 4 trades of 7. / To work on: leave at the stop only.');
    expect(record).toContain("Month's review: Review / 42 orders sent, 9 past a limit, all of them the afternoon of a loss. / To work on first: the number of trades.");
    expect(record).not.toContain('Daily signal');
    // The desk's own test trades are not the trader's.
    expect(record).toContain('Mistakes he tagged, last 90 days: FOMO, 2 trades, -1.0 R.');
    // The order sent an hour ago came before the loss.
    expect(record).toContain('Last 30 days: 3 orders sent, 2 past a limit, 1 of them the same day after a loss.');
    expect(record).toContain('Today: 3 of the 4 trades a day his limit allows; 1 trade closed, 1 lost; the last loss 12 minutes ago, on AMD, -1.0 R; the day at -0.9% of the account, his limit -1.5%.');
    // No amount of money anywhere: only counts, R and percents.
    expect(record).not.toMatch(/900|€|\$/);
  });

  it('finds the main error and the point to work on in a review of the daily signal’s form, with its detail or without', () => {
    const top = 'Weekly review, week of March 2, 2026: 9 trades — 3 plans followed\n\n- What is happening: 6 of the 9 trades were closed by hand, for −1.35 R, on five different stocks.\n- **My reading**: the dominant error is leaving before the stop.\n- What will decide it (next week): the exit left to the stop.\n- For you: PEP has no stop.\n- Follow-up: last advice not applied.';
    const told = '- Weekly review, week of March 2, 2026: 9 trades — 3 plans followed / My reading: the dominant error is leaving before the stop. / What will decide it (next week): the exit left to the stop.';
    for (const rest of ['', '\n\n## Detail\n\n- Dominant error: another one.\n- To work on: something else.', '\n\n- Dominant error: another one.'])
      expect(recordOf({ notes: [note('weekly', top + rest)] }).split('\n')).toContain(told);
    // The reviews of before, in French too, and one of nothing but its title.
    expect(recordOf({ notes: [note('weekly', 'Semaine du 2 au 6 mars : 9 trades\n\nTrades : 7 du ticket.\n\nErreur dominante : sortir à la main.\n\nÀ travailler : le stop.')] })).toContain('- Semaine du 2 au 6 mars : 9 trades / Erreur dominante : sortir à la main. / À travailler : le stop.');
    expect(recordOf({ notes: [note('weekly', '**Week of 23 Feb: 4 trades**\nDominant error: stops moved.\nTo work on: the stop.\n\nTrades of the week. 4 trades.\n\nRules: kept on 3 of 4.')] }).split('\n')).toContain('- Week of 23 Feb: 4 trades / Dominant error: stops moved. / To work on: the stop.');
    // Nothing to work on, said by no one: the advice of the week before is not it.
    const quiet = 'Weekly review: no trade\n\n- Follow-up: last advice, a stop on every position from elsewhere, was applied all week.';
    for (const body of ['Weekly review: no trade', quiet]) expect(recordOf({ notes: [note('weekly', body)] }).split('\n')).toContain('- Weekly review: no trade');
    // The observation month's review has a form of its own: read to its end.
    expect(recordOf({ notes: [note('review', '# Review\n\n42 orders sent, 9 past a limit, all of them the afternoon of a loss.\n\n## Details by week\n\nTo work on first: the number of trades.')] })).toContain('To work on first: the number of trades.');
  });

  it('adds the ticket’s own warning on the stock in front of him, and only on that one', () => {
    const lost = trade({ symbol: 'AMD', closedAt: NOW - 5 * MINUTE_MS, pnl: -900 });
    expect(recordOf({ trades: () => [lost] }, 'AMD')).toContain('The ticket warns him: AMD: a loss closed 5 min ago.');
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
    const notes = [note('weekly', `Week\nDominant error: €1,234 lost on 200 shares. ${'mot '.repeat(200)}\nTo work on: the stop.`)];
    expect(recordOf({ notes })).toContain('€1,234');
    const discreet = recordOf({ notes, discreet: () => true });
    expect(discreet).toContain('[amount] lost on [quantity] shares');
    expect(discreet).not.toContain('1,234');
    expect(Math.max(...discreet.split('\n').map((line) => line.length))).toBeLessThan(400);
  });
});

describe('his last analysis, for him to sum up aloud', () => {
  const analysis = (patch: Partial<ChartAnalysis>): ChartAnalysis => ({ id: 'a', symbol: 'NVDA', period: '1D', kind: 'standard', status: 'done', requestedAt: NOW - 10 * MINUTE_MS, answer: 'Bias: up.', plan: null, ...patch }) as ChartAnalysis;

  it('is the newest one finished, without its detail nor a chat, and says when another is on its way', () => {
    const told = analysisTold(
      [analysis({ status: 'pending', answer: null, requestedAt: NOW - MINUTE_MS }), analysis({ kind: 'chat', answer: 'A chat.' }), analysis({ answer: 'Bias: up.\n\n## Detail\nLong reading.' }), analysis({ answer: 'An older one.' })],
      'NVDA',
      NOW,
    );
    expect(told).toContain('is on its way');
    expect(told).toContain('Bias: up.');
    expect(told).not.toMatch(/Long reading|A chat|An older one/);
  });

  it('is nothing without one', () => {
    expect(analysisTold([analysis({ kind: 'chat' }), analysis({ status: 'failed' as ChartAnalysis['status'] })], 'NVDA', NOW)).toBe('');
  });
});
