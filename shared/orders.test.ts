import { describe, expect, it } from 'vitest';
import { closesPosition, exitThroughMarket, legIssue, livePrice, roleOf, stopPastPrice } from './orders.ts';

describe('orders', () => {
  it('closes a position with an order the other way, not past it', () => {
    expect(closesPosition(100, 'SELL')).toBe(true);
    expect(closesPosition(-100, 'BUY')).toBe(true);
    expect(closesPosition(100, 'BUY')).toBe(false);
    expect(closesPosition(0, 'SELL')).toBe(false);
    expect(closesPosition(100, 'SELL', 100)).toBe(true);
    expect(closesPosition(100, 'SELL', 101)).toBe(false);
  });

  it('names the role of an order alone by what it does and its type', () => {
    expect(roleOf(100, 'SELL', 'STP')).toBe('stop');
    expect(roleOf(100, 'SELL', 'LMT')).toBe('target');
    expect(roleOf(100, 'SELL', 'MKT')).toBe('target');
    expect(roleOf(0, 'SELL', 'STP')).toBe('entry');
    expect(roleOf(100, 'BUY', 'LMT')).toBe('entry');
  });

  it('acts on a live price only', () => {
    expect(livePrice({ quotes: 'realtime' }, 100)).toBe(100);
    expect(livePrice({ quotes: 'delayed' }, 100)).toBeNull();
    expect(livePrice({ quotes: 'realtime' }, null)).toBeNull();
    expect(livePrice({ quotes: 'realtime' }, 0)).toBeNull();
  });

  it('refuses a stop entry past the price, and an exit the market would fill at once', () => {
    expect(stopPastPrice('LONG', 101, 100)).toBe(false);
    expect(stopPastPrice('LONG', 100, 100)).toBe(true);
    expect(stopPastPrice('SHORT', 99, 100)).toBe(false);
    expect(stopPastPrice('SHORT', 101, 100)).toBe(true);
    // Closing a long: the stop below the price, the target above.
    expect(exitThroughMarket('stop', 'SELL', 99, 100)).toBe(false);
    expect(exitThroughMarket('stop', 'SELL', 100, 100)).toBe(true);
    expect(exitThroughMarket('target', 'SELL', 101, 100)).toBe(false);
    expect(exitThroughMarket('target', 'SELL', 99, 100)).toBe(true);
    // Closing a short: the reverse.
    expect(exitThroughMarket('stop', 'BUY', 101, 100)).toBe(false);
    expect(exitThroughMarket('stop', 'BUY', 99, 100)).toBe(true);
    expect(exitThroughMarket('target', 'BUY', 99, 100)).toBe(false);
    expect(exitThroughMarket('target', 'BUY', 101, 100)).toBe(true);
  });

  it('keeps an attached stop under the fill and a target above, the reverse for a sale', () => {
    expect(legIssue('LONG', 100, { stop: 98, target: 104 })).toBeNull();
    expect(legIssue('LONG', 100, { stop: 100, target: null })).toBe('STOP_WRONG_SIDE');
    expect(legIssue('LONG', 100, { stop: null, target: 100 })).toBe('TARGET_WRONG_SIDE');
    expect(legIssue('SHORT', 100, { stop: 102, target: 96 })).toBeNull();
    expect(legIssue('SHORT', 100, { stop: 99, target: null })).toBe('STOP_WRONG_SIDE');
  });
});
