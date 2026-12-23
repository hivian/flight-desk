import { describe, expect, it } from 'vitest';
import { parsePeriod, periodShort, periodTitle } from './periods.ts';

describe('parsePeriod', () => {
  it('reads a day, a week or a month in a letter or a word, a 1 before it or not, and minutes only as min', () => {
    expect(['1mo', 'mois', '1mois', 'J', '1j', 's', '1w'].map(parsePeriod)).toEqual(['1M', '1M', '1M', '1D', '1D', '1W', '1W']);
    expect(['1hin', '1din', '15min'].map(parsePeriod)).toEqual([null, null, '15m']);
  });

  it('reads what a trader types on the chart', () => {
    expect(['5', '5m', '5min', '30', '2'].map(parsePeriod)).toEqual(['5m', '5m', '5m', '30m', '2m']);
    expect(['60', '1h', '120', '240', '4H'].map(parsePeriod)).toEqual(['1h', '1h', '2h', '4h', '4h']);
    expect(['j', '1J', 'd', 's', '1s', 'W', '1M', 'mois'].map(parsePeriod)).toEqual(['1D', '1D', '1D', '1W', '1W', '1W', '1M', '1M']);
    expect(['1m', 'x', ''].map(parsePeriod)).toEqual(['1m', null, null]);
    // 3M is three months, 3m three minutes.
    expect(['3M', '3m', '3'].map(parsePeriod)).toEqual(['3M', '3m', '3m']);
    expect(['6M', '6m', '12M', '1Y', 'a', '1an'].map(parsePeriod)).toEqual(['6M', '6m', '1Y', '1Y', '1Y', '1Y']);
  });

  it('reads an interval of the trader’s own, whole hours as hours, within a year', () => {
    expect(['45', '90', '360', '6h', '3j', '3 jours', '4S', '2M'].map(parsePeriod)).toEqual(['45m', '90m', '6h', '6h', '3D', null, '4W', '2M']);
    expect(['0', '1440', '24h', '366j', '53s', '13M', '2a'].map(parsePeriod)).toEqual([null, null, null, null, null, null, null]);
  });

  it('names an interval, one or many', () => {
    expect((['1m', '45m', '1D', '3D', '1Y'] as const).map((p) => [periodShort(p), periodTitle(p)])).toEqual([['1m', '1 minute'], ['45m', '45 minutes'], ['1J', '1 jour'], ['3J', '3 jours'], ['1A', '1 an']]);
  });
});
