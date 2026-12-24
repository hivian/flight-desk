import { describe, expect, it, vi } from 'vitest';
import { fearGreedAt } from '../../../shared/fear-greed.ts';
import { createFearGreed } from './fear-greed.ts';

const HOUR = 3_600_000;
const DAY = 86_400_000;
// alternative.me's answer: newest first, values and seconds as strings.
const answer = (...days: [number, number][]) => ({ data: days.map(([seconds, value]) => ({ value: String(value), value_classification: 'Fear', timestamp: String(seconds) })) });

describe('the crypto Fear & Greed Index', () => {
  it('reads the history oldest first, asks again after an hour, and keeps the last answer when the site fails', async () => {
    let clock = 0;
    const get = vi.fn().mockResolvedValueOnce(answer([172_800, 12], [86_400, 30])).mockRejectedValueOnce(new Error('down'));
    const fearGreed = createFearGreed(get, () => clock);
    expect(await fearGreed()).toEqual([{ time: DAY, value: 30 }, { time: 2 * DAY, value: 12 }]);
    await fearGreed();
    expect(get).toHaveBeenCalledTimes(1);
    clock = HOUR + 1;
    expect(await fearGreed()).toEqual([{ time: DAY, value: 30 }, { time: 2 * DAY, value: 12 }]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('asks alternative.me itself, and says what it answered when it refuses', async () => {
    const site = vi.fn(async () => Response.json(answer([86_400, 30])));
    vi.stubGlobal('fetch', site);
    try {
      expect(await createFearGreed()()).toEqual([{ time: DAY, value: 30 }]);
      vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
      await expect(createFearGreed()()).rejects.toThrow('alternative.me answers 503.');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses an answer it cannot read, with nothing held', async () => {
    await expect(createFearGreed(async () => ({ data: [{ value: 'x', timestamp: '1' }] }))()).rejects.toThrow();
  });

  it('gives each bar the index at its close, none before its first day', () => {
    const points = [{ time: 2 * DAY, value: 30 }, { time: 3 * DAY, value: 12 }, { time: 4 * DAY, value: 20 }];
    // Daily bars at 9:00 UTC: each takes its own day's value; the last one the latest.
    expect(fearGreedAt(points, [1, 2, 3, 4].map((d) => ({ timestamp: d * DAY + 9 * HOUR })))).toEqual([30, 12, 20, 20]);
    // One weekly bar before the index, one over its days.
    expect(fearGreedAt(points, [{ timestamp: 0 }, { timestamp: DAY }])).toEqual([null, 20]);
  });
});
