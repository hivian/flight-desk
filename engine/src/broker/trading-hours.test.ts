import { describe, expect, it } from 'vitest';
import { zonedTime } from '../../../shared/time.ts';
import { sessionAt, sessionHoursOf, tradingHours } from './trading-hours.ts';

const NY = 'US/Eastern';
const at = (zone: string, day: number, hour: number, minute = 0) => zonedTime(zone, 2026, 11, day, hour, minute);

describe('trading hours', () => {
  const hours = tradingHours('20261113:0930-20261113:1600;20261114:CLOSED;20261115:CLOSED;20261116:0930-20261116:1600', NY)!;

  it('reads the days and their regular session', () => {
    expect(hours.days.get('20261113')).toEqual({ start: at(NY, 13, 9, 30), end: at(NY, 13, 16) });
    expect(hours.days.get('20261114')).toBeNull();
    expect(tradingHours(undefined, NY)).toBeNull();
    expect(tradingHours('', NY)).toBeNull();
  });

  it('places a trade before, within or after the session, a closed day after the last one', () => {
    expect(sessionAt(hours, at(NY, 13, 5))).toBe('pre');
    expect(sessionAt(hours, at(NY, 13, 9, 30))).toBe('regular');
    expect(sessionAt(hours, at(NY, 13, 15, 59))).toBe('regular');
    expect(sessionAt(hours, at(NY, 13, 16))).toBe('post');
    expect(sessionAt(hours, at(NY, 13, 19, 59))).toBe('post');
    expect(sessionAt(hours, at(NY, 14, 12))).toBe('post');
  });

  it('knows nothing of a day past the hours given', () => {
    expect(sessionAt(hours, at(NY, 17, 12))).toBeNull();
  });

  it('reads a future against its trading hours, a stock against its liquid hours', () => {
    // ES as IBKR details it: Globex from 17:00 to 16:00 Central, Wall Street's hours as the liquid ones.
    const es = { contract: { secType: 'CONTFUT' }, tradingHours: '20261122:1700-20261123:1600;20261123:1700-20261124:1600', liquidHours: '20261123:0830-20261123:1600;20261124:0830-20261124:1600', timeZoneId: 'US/Central' };
    const night = at('US/Central', 23, 2, 50);
    expect(sessionAt(sessionHoursOf(es)!, night)).toBe('regular');
    expect(sessionAt(sessionHoursOf(es)!, at('US/Central', 23, 16, 30))).toBe('pre');
    expect(sessionAt(sessionHoursOf({ ...es, contract: { secType: 'STK' } })!, night)).toBe('pre');
  });

  it('tells the night of a US stock from its pre-market and after-hours, all on SMART since 6 Dec. 2026', () => {
    // AAPL as IBKR details it on SMART, Monday 7 December 2026: Sunday's day closed, its night from 21:00.
    const aapl = { contract: { secType: 'STK', currency: 'USD' }, liquidHours: '20261206:CLOSED;20261207:0930-20261207:1600;20261208:0930-20261208:1600', timeZoneId: NY };
    const us = sessionHoursOf(aapl)!;
    const dec = (day: number, hour: number, minute = 0) => zonedTime(NY, 2026, 12, day, hour, minute);
    expect(sessionAt(us, dec(6, 21, 30))).toBe('overnight');
    expect(sessionAt(us, dec(7, 3, 55))).toBe('overnight');
    expect(sessionAt(us, dec(7, 4))).toBe('pre');
    expect(sessionAt(us, dec(7, 9, 30))).toBe('regular');
    expect(sessionAt(us, dec(7, 19, 59))).toBe('post');
    expect(sessionAt(us, dec(7, 22))).toBe('overnight');
    // The night of a day IBKR's hours do not reach yet is the night all the same.
    expect(sessionAt(us, dec(13, 21))).toBe('overnight');
    // A stock in another currency, a future: no night of their own.
    expect(sessionHoursOf({ ...aapl, contract: { secType: 'STK', currency: 'EUR' } })!.day).toBeUndefined();
    expect(sessionHoursOf({ ...aapl, contract: { secType: 'CONTFUT', currency: 'USD' }, tradingHours: aapl.liquidHours })!.day).toBeUndefined();
  });

  it('reads the hours of a European exchange in its own zone', () => {
    const paris = tradingHours('20261113:0900-20261113:1740;20261114:CLOSED', 'MET')!;
    expect(sessionAt(paris, at('Europe/Paris', 13, 8, 59))).toBe('pre');
    expect(sessionAt(paris, at('Europe/Paris', 13, 12))).toBe('regular');
    expect(sessionAt(paris, at('Europe/Paris', 13, 17, 40))).toBe('post');
  });
});
