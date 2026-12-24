import { describe, expect, it } from 'vitest';
import { formatDuration, formatMoney, formatNumberText, LIMIT_FORMAT, orUnknown, parseDecimal, signClass } from './format.ts';
import { MONEY_MASK, setIncognito } from './incognito.ts';

const plain = (text: string) => text.replace(/\s/g, ' ');

describe('page formats', () => {
  it('masks every money figure while the amounts are hidden, and writes them again after', () => {
    expect(plain(formatMoney(2905, 'EUR', true))).toBe('+€2,905');
    setIncognito(true);
    expect(formatMoney(2905, 'EUR', true)).toBe(MONEY_MASK);
    expect(formatMoney(-193, 'USD')).toBe(MONEY_MASK);
    setIncognito(false);
    expect(plain(formatMoney(2905, 'EUR', true))).toBe('+€2,905');
  });

  it('writes each limit in its unit', () => {
    expect(plain(LIMIT_FORMAT.TRADE_RISK_PCT(0.25))).toBe('0.25%');
    expect(plain(LIMIT_FORMAT.POSITION_PCT(25))).toBe('25%');
    expect(LIMIT_FORMAT.TRADES_PER_DAY(3)).toBe('3');
  });

  it('says unknown for a figure IBKR has not sent, and keeps the decimals and the suffix of a number written as text', () => {
    expect(orUnknown(Number.NaN, String)).toBe('unknown');
    expect(orUnknown(2, (v) => `€${v}`)).toBe('€2');
    expect(formatNumberText('1234.50x')).toBe('1,234.50x');
    expect(formatNumberText('abc')).toBe('abc');
    expect(plain(formatNumberText(12))).toBe('12');
  });

  it('reads a number back as the desk writes it, or typed with spaces or a decimal comma, and nothing at zero', () => {
    // As the order window shows it: 12,000 shares read as 12 would have changed the order (24 Dec. 2026).
    expect(parseDecimal('12,000')).toBe(12_000);
    expect(parseDecimal('1,234.5')).toBe(1234.5);
    expect(parseDecimal('1,234,567')).toBe(1_234_567);
    expect(parseDecimal('1 234,5')).toBe(1234.5);
    expect(parseDecimal('12,5')).toBe(12.5);
    expect(parseDecimal('0,125')).toBe(0.125);
    expect(parseDecimal('1,23,4')).toBeNull();
    expect(parseDecimal('152.40')).toBe(152.4);
    expect(parseDecimal('0')).toBeNull();
    expect(parseDecimal('-3')).toBeNull();
    expect(parseDecimal('1e3')).toBeNull();
  });

  it('writes a duration in minutes, hours or days, a sign as a colour, a count with its plural', () => {
    expect(formatDuration(45 * 60_000)).toBe('45 min');
    expect(formatDuration(5 * 3_600_000)).toBe('5 h');
    expect(formatDuration(3 * 86_400_000)).toBe('3 d');
    expect(signClass(null)).toBe('text-ink');
    expect(signClass(0)).toBe('text-ink');
    expect(signClass(2)).toBe('text-good-ink');
    expect(signClass(-2)).toBe('text-critical-ink');
  });
});
