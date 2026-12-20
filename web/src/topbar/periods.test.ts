import { describe, expect, it } from 'vitest';
import { parsePeriod } from './periods.ts';

describe('parsePeriod', () => {
  it('reads a day, a week or a month in a letter or a word, a 1 before it or not, and minutes only as min', () => {
    expect(['1mo', 'mois', '1mois', 'J', '1j', 's', '1w'].map(parsePeriod)).toEqual(['1M', '1M', '1M', '1D', '1D', '1W', '1W']);
    expect(['1hin', '1din', '15min'].map(parsePeriod)).toEqual([null, null, '15m']);
  });

  it('reads what a trader types on the chart', () => {
    expect(['5', '5m', '5min', '30', '2'].map(parsePeriod)).toEqual(['5m', '5m', '5m', '30m', '2m']);
    expect(['60', '1h', '120', '240', '4H'].map(parsePeriod)).toEqual(['1h', '1h', '2h', '4h', '4h']);
    expect(['j', '1J', 'd', 's', '1s', 'W', '1M', 'mois'].map(parsePeriod)).toEqual(['1D', '1D', '1D', '1W', '1W', '1W', '1M', '1M']);
    expect(['1m', '45', 'x', ''].map(parsePeriod)).toEqual(['1m', null, null, null]);
    // 3M is three months, 3m three minutes.
    expect(['3M', '3m', '3'].map(parsePeriod)).toEqual(['3M', '3m', '3m']);
    expect(['6M', '6m', '12M', '1Y', 'a', '1an'].map(parsePeriod)).toEqual(['6M', null, '1Y', '1Y', '1Y', '1Y']);
  });
});
