import { describe, expect, it } from 'vitest';
import { brokerFuture, continuousName, futureRoots } from './index-futures.ts';

describe('index futures', () => {
  it('finds an index by its name, a word of it or an alias, whatever the case and signs', () => {
    expect(futureRoots('nasdaq')).toEqual(['NQ']);
    // The index first, then Spain's, whose name starts alike.
    expect(futureRoots('s&p')).toEqual(['ES', 'MIX']);
    expect(futureRoots('sp500')).toEqual(['ES']);
    expect(futureRoots('Dax')).toEqual(['FDAX']);
    expect(futureRoots('stoxx')).toEqual(['FESX']);
    expect(futureRoots('cac')).toEqual(['FCE']);
    expect(futureRoots('volatility')).toEqual(['VX']);
  });

  it('finds it by its root or its IBKR symbol, with or without the 1 of the continuous future', () => {
    expect(futureRoots('nq')).toEqual(['NQ']);
    expect(futureRoots('NQ1!')).toEqual(['NQ']);
    expect(futureRoots('dax1')).toEqual(['FDAX']);
  });

  it('takes any other future typed as continuous, and leaves out what only contains the query', () => {
    expect(futureRoots('gc1')).toEqual(['GC']);
    expect(futureRoots('ones')).toEqual([]);
    expect(futureRoots('  ')).toEqual([]);
  });

  it('asks IBKR for an index by its symbol and its standard contract', () => {
    expect(brokerFuture('FDAX')).toEqual({ symbol: 'DAX', tradingClass: 'FDAX' });
    expect(brokerFuture('NQ')).toEqual({ symbol: 'NQ', tradingClass: 'NQ' });
    expect(brokerFuture('GC')).toEqual({ symbol: 'GC' });
  });

  it('names a continuous future after its index when known', () => {
    expect(continuousName('NQ', 'E-mini NASDAQ 100 ')).toBe('Nasdaq 100, continu');
    expect(continuousName('GC', 'Gold ')).toBe('Gold, continu');
  });
});
