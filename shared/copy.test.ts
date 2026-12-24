import { describe, expect, it } from 'vitest';
import { againstPositionMessage, chartOnlyMessage, marketRefusalMessage, offTickMessage, planIssueMessage } from './copy.ts';

describe('planIssueMessage', () => {
  it('names each flaw of a plan, the side telling where the stop and the target belong', () => {
    expect(planIssueMessage('MISSING_PRICE', 'LONG')).toBe('A price is missing.');
    expect(planIssueMessage('NON_POSITIVE_PRICE', 'SHORT')).toBe('A price must be positive.');
    expect(planIssueMessage('STOP_WRONG_SIDE', 'LONG')).toBe("The stop must be below the entry.");
    expect(planIssueMessage('STOP_WRONG_SIDE', 'SHORT')).toBe("The stop must be above the entry.");
    expect(planIssueMessage('TARGET_WRONG_SIDE', 'LONG')).toBe("The target must be above the entry.");
    expect(planIssueMessage('TARGET_WRONG_SIDE', 'SHORT')).toBe("The target must be below the entry.");
  });
});

describe('marketRefusalMessage', () => {
  it('says a stop already crossed, with the last price to the cent', () => {
    expect(marketRefusalMessage({ kind: 'STOP_CROSSED', side: 'LONG', last: 152 })).toBe("The stop is already crossed, the price is at 152.00: it would trigger on entry.");
  });

  it('says an exit the market would fill at once, stop or target, and points to the market order', () => {
    expect(marketRefusalMessage({ kind: 'EXIT_THROUGH_MARKET', role: 'stop', last: 152.5 })).toBe('This stop would trigger at once, the price is at 152.50. To exit now, use a market order.');
    expect(marketRefusalMessage({ kind: 'EXIT_THROUGH_MARKET', role: 'target', last: 152.5 })).toBe("This target would fill at once, the price is at 152.50. To exit now, use a market order.");
  });

  it('says a stop entry on the wrong side of the price, for a purchase and for a short sale', () => {
    expect(marketRefusalMessage({ kind: 'STOP_ENTRY_PAST_PRICE', side: 'LONG', last: 1234.5 })).toBe('A buy stop below the price would fill at market right away, the price is at 1,234.50. Use a limit or a market order.');
    expect(marketRefusalMessage({ kind: 'STOP_ENTRY_PAST_PRICE', side: 'SHORT', last: 10 })).toBe('A sell stop above the price would fill at market right away, the price is at 10.00. Use a limit or a market order.');
  });
});

describe('the other refusals', () => {
  it('names the level off the tick grid, with the tick as given', () => {
    expect(offTickMessage('stop', 0.01)).toBe("The stop is not on the tick size (0.01).");
    expect(offTickMessage('entry', 0.5)).toBe("The entry is not on the tick size (0.5).");
    expect(offTickMessage('target', 1)).toBe("The target is not on the tick size (1).");
  });

  it('says what is held before a plan against it, long or short, the shares counted without a sign', () => {
    expect(againstPositionMessage('AIR', 40)).toMatch(/^You hold 40 AIR: a short trade would reverse the position/);
    expect(againstPositionMessage('AIR', -1200)).toMatch(/^You are short 1,200 AIR: a long trade would reverse the position/);
  });

  it('says why a charted-only symbol takes no order: an index, a metal, a foreign listing, else a continuous future', () => {
    expect(chartOnlyMessage('SPX.IND')).toBe('SPX.IND is an index: chart only, no orders.');
    expect(chartOnlyMessage('XAUUSD')).toBe('XAUUSD is a spot metal: chart only, no orders.');
    expect(chartOnlyMessage('XAGEUR')).toMatch(/.* is a spot metal: chart only, no orders\./);
    expect(chartOnlyMessage('D05.SGD')).toBe('D05.SGD is quoted in SGD, a currency the desk does not trade: chart only, no orders.');
    expect(chartOnlyMessage('ES')).toBe('ES is a continuous future: chart only, no orders.');
    // A listing in a currency the desk trades is no foreign listing: the future's wording stands in.
    expect(chartOnlyMessage('1810.USD')).toMatch(/.* is a continuous future: chart only, no orders\./);
  });
});
