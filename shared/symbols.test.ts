import { describe, expect, it } from 'vitest';
import { chartOnly, continuousQuery, continuousRoot, continuousSymbol, cryptoSymbol, cryptoTicker, foreignListing, foreignSymbol, indexSymbol, indexTicker, isMetal, hasExtendedHours } from './schemas.ts';

describe('continuous futures', () => {
  it('reads a search as one when it ends in 1, the ! optional', () => {
    expect(['nq1', 'ES1!', ' rty1 ', 'NQ'].map(continuousQuery)).toEqual(['NQ', 'ES', 'RTY', null]);
  });

  it('names them as TradingView does, and knows a stock is none', () => {
    expect(continuousSymbol('NQ')).toBe('NQ1!');
    expect(['NQ1!', 'ES1', 'AIR', 'BRK B'].map(continuousRoot)).toEqual(['NQ', null, null, null]);
  });
});

describe('cash indices', () => {
  it('marks an index apart from a stock of the same ticker, and keeps both off the order ticket', () => {
    expect(indexSymbol('SPX')).toBe('SPX.IND');
    expect(['SPX.IND', 'SPX', 'NQ1!'].map(indexTicker)).toEqual(['SPX', null, null]);
    expect(['SPX.IND', 'NQ1!', 'AIR'].map(chartOnly)).toEqual([true, true, false]);
  });
});

describe('cryptocurrencies and metals', () => {
  it('names a cryptocurrency as IBKR does, knows a metal in spot, and keeps the metal off the order ticket', () => {
    expect(cryptoSymbol('BTC')).toBe('BTC.USD');
    expect(['BTC.USD', 'SHIB.USD', 'BTC', 'SPX.IND'].map(cryptoTicker)).toEqual(['BTC', 'SHIB', null, null]);
    expect(['XAUUSD', 'XAGUSD', 'XPTEUR', 'XAU', 'XYZUSD'].map(isMetal)).toEqual([true, true, true, false, false]);
    // A cryptocurrency trades (in fractions, under IBKR's rules); a metal in spot is charted only.
    expect(['BTC.USD', 'XAUUSD', 'AIR'].map(chartOnly)).toEqual([false, true, false]);
  });
});

describe('stocks in another currency', () => {
  it('carry their currency after their ticker, charted only; a stock, an index or a cryptocurrency is none', () => {
    expect(foreignSymbol('7203', 'JPY')).toBe('7203.JPY');
    expect(foreignListing('7203.JPY')).toEqual({ ticker: '7203', currency: 'JPY' });
    expect(chartOnly('7203.JPY')).toBe(true);
    // Hong Kong's dollar is traded: its stocks keep their plain ticker.
    expect(['AIR', 'BTC.USD', 'SPX.IND', 'XIACY', '1810.HKD'].map(foreignListing)).toEqual([null, null, null, null, null]);
  });
});

describe('hasExtendedHours', () => {
  it('is a US stock’s alone: not Euronext, Hong Kong, a future, an index nor a cryptocurrency', () => {
    expect(hasExtendedHours({ symbol: 'AAPL', currency: 'USD', exchange: 'NASDAQ' })).toBe(true);
    expect(hasExtendedHours({ symbol: 'SPY', currency: 'USD', exchange: 'ARCA' })).toBe(true);
    expect(hasExtendedHours({ symbol: 'AIR', currency: 'EUR', exchange: 'SBF' })).toBe(false);
    expect(hasExtendedHours({ symbol: '9880', currency: 'HKD', exchange: 'SEHK' })).toBe(false);
    expect(hasExtendedHours({ symbol: 'NQ1!', currency: 'USD', exchange: 'CME' })).toBe(false);
    expect(hasExtendedHours({ symbol: 'BTC.USD', currency: 'USD', exchange: 'ZEROHASH' })).toBe(false);
  });
});
