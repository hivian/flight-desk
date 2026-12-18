import { describe, expect, it } from 'vitest';
import { snapshotName } from './snapshot.ts';

describe('chart snapshot', () => {
  it('names the image after the stock, the period and the moment, in a name every system takes', () => {
    expect(snapshotName('AIR', '15m', new Date(2026, 10, 14, 18, 5))).toBe('AIR_15m_2026-11-14_18-05.png');
    expect(snapshotName('BTC.USD', '1D', new Date(2026, 0, 2, 9, 0))).toBe('BTC.USD_1D_2026-01-02_09-00.png');
    expect(snapshotName('BRK B', '1h', new Date(2026, 0, 2, 9, 0))).toBe('BRK_B_1h_2026-01-02_09-00.png');
  });
});
