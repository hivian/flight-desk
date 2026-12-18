import { describe, expect, it } from 'vitest';
import { LabNoteInput, LabProposalChange, LabRunChange, LabRunInput, LabStrategyInput, Wake } from './lab.ts';

const firstIssue = (result: { success: boolean; error?: { issues: { message: string }[] } }) => (result.success ? null : result.error!.issues[0]!.message);

describe('LabRunInput', () => {
  it('fills a run from its name alone: ten thousand euros, three hundred turns, from 2 January 2020, not blind', () => {
    expect(LabRunInput.parse({ name: ' Essai ' })).toEqual({ name: 'Essai', capital: 10_000, baseCurrency: 'EUR', maxTurns: 300, startDay: '2020-01-02', blind: false });
  });

  it('wants the last day after the first, not on it nor before', () => {
    expect(firstIssue(LabRunInput.safeParse({ name: 'x', startDay: '2021-01-04', endDay: '2021-01-04' }))).toBe('Le dernier jour doit suivre le premier.');
    expect(firstIssue(LabRunInput.safeParse({ name: 'x', startDay: '2021-01-04', endDay: '2020-12-31' }))).toBe('Le dernier jour doit suivre le premier.');
    expect(LabRunInput.safeParse({ name: 'x', startDay: '2021-01-04', endDay: '2021-01-05' }).success).toBe(true);
    // Against the default start too.
    expect(LabRunInput.safeParse({ name: 'x', endDay: '2019-06-01' }).success).toBe(false);
  });

  it('refuses a blank name, a capital at zero or past a hundred million, turns out of range, a day misspelt', () => {
    expect(LabRunInput.safeParse({ name: '  ' }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', capital: 0 }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', capital: 1e8 + 1 }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', maxTurns: 0 }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', maxTurns: 5001 }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', maxTurns: 2.5 }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', startDay: '2 janvier 2020' }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', baseCurrency: 'HKD' }).success).toBe(false);
  });

  it('takes the limits whole and positive, and a strategy taken over from a run at a version from one', () => {
    const limits = { TRADE_RISK_PCT: 0.5, POSITION_PCT: 20, DAY_LOSS_PCT: 2, TRADES_PER_DAY: 5, MARGIN_CUSHION_PCT: 30 };
    expect(LabRunInput.safeParse({ name: 'x', limits }).success).toBe(true);
    expect(LabRunInput.safeParse({ name: 'x', limits: { ...limits, DAY_LOSS_PCT: 0 } }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', limits: { TRADE_RISK_PCT: 0.5 } }).success).toBe(false);
    expect(LabRunInput.safeParse({ name: 'x', fromRun: { runId: 'r1', version: 1 } }).success).toBe(true);
    expect(LabRunInput.safeParse({ name: 'x', fromRun: { runId: 'r1', version: 0 } }).success).toBe(false);
  });
});

describe('LabRunChange', () => {
  it('changes nothing, or the name, the turns and the limits within their bounds', () => {
    expect(LabRunChange.parse({})).toEqual({});
    expect(LabRunChange.parse({ name: ' Repris ', maxTurns: 10 })).toEqual({ name: 'Repris', maxTurns: 10 });
    expect(LabRunChange.safeParse({ name: '' }).success).toBe(false);
    expect(LabRunChange.safeParse({ maxTurns: 0 }).success).toBe(false);
  });
});

describe('Wake', () => {
  it('needs bars, a fill or a level: an empty wake, a fill denied or no level asks nothing', () => {
    const nothing = 'Un réveil demande des bougies, une exécution ou un niveau.';
    expect(firstIssue(Wake.safeParse({}))).toBe(nothing);
    expect(firstIssue(Wake.safeParse({ onFill: false }))).toBe(nothing);
    expect(firstIssue(Wake.safeParse({ levels: [] }))).toBe(nothing);
    expect(Wake.safeParse({ bars: 1 }).success).toBe(true);
    expect(Wake.safeParse({ onFill: true }).success).toBe(true);
    expect(Wake.safeParse({ levels: [{ symbol: 'AAPL', price: 100 }] }).success).toBe(true);
    expect(Wake.safeParse({ bars: 60, onFill: true, levels: [{ symbol: 'AAPL', price: 100 }] }).success).toBe(true);
  });

  it('bounds the bars from one to sixty, whole, the levels to twenty at positive prices', () => {
    expect(Wake.safeParse({ bars: 0 }).success).toBe(false);
    expect(Wake.safeParse({ bars: 61 }).success).toBe(false);
    expect(Wake.safeParse({ bars: 1.5 }).success).toBe(false);
    expect(Wake.safeParse({ levels: [{ symbol: 'AAPL', price: 0 }] }).success).toBe(false);
    expect(Wake.safeParse({ levels: [{ symbol: '', price: 1 }] }).success).toBe(false);
    expect(Wake.safeParse({ levels: [{ symbol: 'A'.repeat(13), price: 1 }] }).success).toBe(false);
    expect(Wake.safeParse({ levels: Array.from({ length: 21 }, () => ({ symbol: 'AAPL', price: 1 })) }).success).toBe(false);
  });
});

describe('the lab texts', () => {
  it('trims a strategy and a note, and refuses them empty or of an unknown kind', () => {
    expect(LabStrategyInput.parse({ body: ' # V1 ', reason: ' first ' })).toEqual({ body: '# V1', reason: 'first' });
    expect(LabStrategyInput.safeParse({ body: ' ', reason: 'x' }).success).toBe(false);
    expect(LabStrategyInput.safeParse({ body: 'x', reason: '' }).success).toBe(false);
    expect(LabStrategyInput.safeParse({ body: 'x'.repeat(20_001), reason: 'y' }).success).toBe(false);
    expect(LabNoteInput.parse({ kind: 'lesson', body: ' Deux stops serrés. ' })).toEqual({ kind: 'lesson', body: 'Deux stops serrés.' });
    expect(LabNoteInput.safeParse({ kind: 'diary', body: 'x' }).success).toBe(false);
    expect(LabNoteInput.safeParse({ kind: 'turn', body: 'x'.repeat(4001) }).success).toBe(false);
  });

  it('lets the trader open or dismiss a proposal, never put it back to proposed', () => {
    expect(LabProposalChange.safeParse({ status: 'opened' }).success).toBe(true);
    expect(LabProposalChange.safeParse({ status: 'dismissed' }).success).toBe(true);
    expect(LabProposalChange.safeParse({ status: 'proposed' }).success).toBe(false);
  });
});
