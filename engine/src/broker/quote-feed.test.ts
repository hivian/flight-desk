import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Quote } from '../../../shared/schemas.ts';
import { createQuoteFeed, QUOTE_FRESH_MS } from './quote-feed.ts';

const quote = (symbol: string, last: number): Quote => ({ symbol, last, previousClose: null, session: 'regular' });

describe('quote feed', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps the last price a minute, and sends the changed quotes together once a second', () => {
    vi.useFakeTimers();
    let push: (quote: Quote) => void = () => undefined;
    const stop = vi.fn();
    const at = { now: 0 };
    const feed = createQuoteFeed({ onQuote: (listener) => ((push = listener), stop) }, () => at.now);
    const changed: string[][] = [];
    const unwatch = feed.watch((quotes) => changed.push(quotes.map((q) => `${q.symbol} ${q.last}`)));

    expect(feed.last('AIR')).toBeNull();
    push(quote('AIR', 150));
    push(quote('AIR', 151));
    push(quote('TTE', 58));
    expect(feed.last('AIR')).toBe(151);
    vi.advanceTimersByTime(1000);
    expect(changed).toEqual([['AIR 151', 'TTE 58']]);
    // Nothing new: nothing sent.
    vi.advanceTimersByTime(1000);
    expect(changed).toHaveLength(1);
    expect(feed.all().map((q) => q.symbol)).toEqual(['AIR', 'TTE']);

    at.now += QUOTE_FRESH_MS + 1;
    expect(feed.last('AIR')).toBeNull();
    unwatch();
    push(quote('AIR', 152));
    vi.advanceTimersByTime(1000);
    expect(changed).toHaveLength(1);
    feed.close();
    expect(stop).toHaveBeenCalled();
  });
});
