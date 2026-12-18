import { describe, expect, it } from 'vitest';
import { isCritical, isRelease, newsSymbols } from './news-rules.ts';

const NONE = new Set<string>();
const news = (headline: string, symbols: string[] = []) => ({ headline, symbols });

describe('news rules', () => {
  it('knows a US release by its form and its S&P 500 tag, not a company result written alike', () => {
    expect(isRelease('USA CPI (MoM) For Oct. 0.4% Vs 0.3% Est.', ['SPY'])).toBe(true);
    expect(isRelease('USA JOLTS Job Openings For September 7.523M Vs 7.150M Est', ['SPY'])).toBe(true);
    expect(isRelease('Bayer Q3 EPS €1.10 Vs €1.02 Est.', ['BAYRY'])).toBe(false);
  });

  it('rings for a major figure, a rate decision, or a stock held, and for nothing else', () => {
    expect(isCritical(news('USA CPI (MoM) For Oct. 0.4% Vs 0.3% Est.', ['SPY']), NONE)).toBe(true);
    expect(isCritical(news('USA Nonfarm Payrolls For October 150K Vs 120K Est.', ['SPY']), NONE)).toBe(true);
    expect(isCritical(news('USA Factory Orders (MoM) For September 1.8% Vs 1.2% Est', ['SPY']), NONE)).toBe(false);
    // An article on the figure, not the figure.
    expect(isCritical(news('CPI Inflation Beats Projections, Bitcoin Holds at $74,000', ['BTCUSD']), NONE)).toBe(false);
    expect(isCritical(news('Fed Leaves Interest Rates Unchanged At 4.25%-4.50%'), NONE)).toBe(true);
    expect(isCritical(news('ECB Cuts Rates By 25 Basis Points'), NONE)).toBe(true);
    expect(isCritical(news("Fed's Logan Says After Two More Rate Hikes, It Would Make Sense To Pause"), NONE)).toBe(false);
    expect(isCritical(news('CoreWeave Q3 Adj. EPS $(0.95) Beats $(1.16) Estimate', ['CRWV']), new Set(['CRWV']))).toBe(true);
    expect(isCritical(news('CoreWeave Q3 Adj. EPS $(0.95) Beats $(1.16) Estimate', ['CRWV']), NONE)).toBe(false);
  });

  it('follows the US stocks only, whose tickers Benzinga uses', () => {
    expect(newsSymbols([{ symbol: 'NVDA', currency: 'USD' }, { symbol: 'AIR', currency: 'EUR' }])).toEqual(new Set(['NVDA']));
  });
});
