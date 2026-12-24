import { describe, expect, it } from 'vitest';
import { formatMoney, formatPct, formatUnitPrice } from './format.ts';

// Intl's spaces (narrow, no-break) as plain ones.
const plain = (text: string) => text.replace(/[  ]/g, ' ');

describe('money in any currency', () => {
  it('writes yen without decimals, a price in pence in pence and an amount in pence in pounds', () => {
    expect(plain(formatUnitPrice(2345, 'JPY'))).toBe('¥2,345');
    expect(plain(formatUnitPrice(152.4, 'EUR'))).toBe('€152.40');
    expect(plain(formatUnitPrice(72.5, 'GBX'))).toBe('GBX 72.50');
    expect(plain(formatMoney(725_000, 'GBX'))).toBe('£7,250');
    expect(plain(formatMoney(-1234, 'CHF', true))).toBe('-CHF 1,234');
  });
});

describe('a percentage', () => {
  it('keeps one decimal, its sign against the figure', () => {
    expect(formatPct(71.26)).toBe('71.3%');
  });
});
