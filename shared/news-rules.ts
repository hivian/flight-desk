import type { ListingCurrency, NewsItem } from './schemas.ts';

// An economic figure against its forecast, as Benzinga writes the US releases and tags them with the S&P 500:
// « USA CPI (MoM) For Oct. 0.4% Vs 0.3% Est. ». Companies write their results alike, without the tag.
const RELEASE = /\bVs\.?\s+[-+]?\$?[\d.,]+\s?[%KMBT]?\s*Est\b/i;
const MARKET_TAG = 'SPY';
export const isRelease = (headline: string, symbols: readonly string[]) => symbols.includes(MARKET_TAG) && RELEASE.test(headline);

// The figures that move the whole market at their release.
const MAJOR_FIGURE = /\b(CPI|Consumer Price Index|PPI|Producer Price|PCE|Nonfarm|Non-Farm|Payrolls|Unemployment Rate|GDP|Retail Sales|ISM)\b/i;
// A central bank's rate decision, not one of its members speaking: « Fed Leaves Rates Unchanged ».
const RATE_DECISION = /^(The )?(Fed|FOMC|Federal Reserve|ECB|European Central Bank)\b(?!.*\bSays\b).*\b(leaves|holds|keeps|raises|hikes|cuts|lowers)\b.*\brates?\b/i;

// A headline worth a ring: a major figure released, a rate decision, or news of a stock the account holds.
export const isCritical = (item: Pick<NewsItem, 'headline' | 'symbols'>, held: ReadonlySet<string>) =>
  (isRelease(item.headline, item.symbols) && MAJOR_FIGURE.test(item.headline)) ||
  RATE_DECISION.test(item.headline) ||
  item.symbols.some((symbol) => held.has(symbol));

// The stocks whose headlines are the trader's: the US ones only, as Benzinga names them. A European ticker is often a
// US company's too (AIR is Airbus in Paris, AAR Corp. in New York).
export const newsSymbols = (stocks: readonly { symbol: string; currency: ListingCurrency }[]) =>
  new Set(stocks.filter((stock) => stock.currency === 'USD').map((stock) => stock.symbol));
