import { describe, expect, it, vi } from 'vitest';
import type { Instrument, ScanRow } from '../../../shared/schemas.ts';
import { createScanner } from './scanner.ts';

const SMCI: ScanRow = { rank: 1, symbol: 'SMCI', name: 'SUPER MICRO COMPUTER INC', currency: 'USD', exchange: 'NASDAQ' };

function broker() {
  const followed: Instrument[] = [];
  let answer: () => Promise<ScanRow[]> = async () => [SMCI];
  return {
    followed,
    answer: (next: () => Promise<ScanRow[]>) => (answer = next),
    scan: vi.fn(() => answer()),
    instruments: () => followed,
    follow: vi.fn(async ({ symbol }: { symbol: string }) => {
      const instrument = { symbol } as Instrument;
      followed.push(instrument);
      return instrument;
    }),
  };
}

describe('the scanner', () => {
  it('keeps a scan five minutes, the same one asked meanwhile sharing it, and asks a refused one again', async () => {
    let now = 0;
    const gateway = broker();
    const scanner = createScanner(gateway, () => now);
    expect(await Promise.all([scanner.run('TOP_PERC_GAIN', 'US'), scanner.run('TOP_PERC_GAIN', 'US')])).toEqual([[SMCI], [SMCI]]);
    expect(gateway.scan).toHaveBeenCalledTimes(1);
    await scanner.run('TOP_PERC_GAIN', 'PARIS');
    expect(gateway.scan).toHaveBeenCalledTimes(2);
    now = 4 * 60_000;
    await scanner.run('TOP_PERC_GAIN', 'US');
    expect(gateway.scan).toHaveBeenCalledTimes(2);
    now = 6 * 60_000;
    await scanner.run('TOP_PERC_GAIN', 'US');
    expect(gateway.scan).toHaveBeenCalledTimes(3);
    gateway.answer(() => Promise.reject(new Error('IBKR refuses this scan')));
    await expect(scanner.run('MOST_ACTIVE', 'HK')).rejects.toThrow('refuse');
    gateway.answer(async () => []);
    expect(await scanner.run('MOST_ACTIVE', 'HK')).toEqual([]);
  });

  it('asks the broker one scan at a time', async () => {
    const gateway = broker();
    let release = () => {};
    gateway.answer(() => new Promise((resolve) => (release = () => resolve([SMCI]))));
    const scanner = createScanner(gateway, () => 0);
    const first = scanner.run('TOP_PERC_GAIN', 'US');
    const second = scanner.run('TOP_PERC_LOSE', 'US');
    await Promise.resolve();
    expect(gateway.scan).toHaveBeenCalledTimes(1);
    gateway.answer(async () => []);
    release();
    await Promise.all([first, second]);
    expect(gateway.scan).toHaveBeenCalledTimes(2);
  });

  it('follows a stock a scan found, once, and no other', async () => {
    const gateway = broker();
    const scanner = createScanner(gateway, () => 0);
    await scanner.follow('SMCI');
    expect(gateway.follow).not.toHaveBeenCalled();
    await scanner.run('HOT_BY_VOLUME', 'US');
    await scanner.follow('SMCI');
    await scanner.follow('SMCI');
    await scanner.follow('AAPL');
    expect(gateway.follow.mock.calls).toEqual([[{ symbol: 'SMCI', currency: 'USD', primaryExchange: 'NASDAQ' }]]);
  });
});
