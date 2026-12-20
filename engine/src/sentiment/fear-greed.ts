import { SECOND_MS } from '../../../shared/time.ts';
import { z } from 'zod';
import type { FearGreedPoint } from '../../../shared/fear-greed.ts';
import { msg, t } from '../../../shared/i18n.ts';

const SOURCE = 'https://api.alternative.me/fng/?limit=0&format=json';
const TIMEOUT_MS = 10_000;
// The index changes once a day, at midnight UTC: asked again after an hour, it is never a day late.
const FRESH_MS = 60 * 60_000;
const FAILED = msg('alternative.me répond {status}.');
const Answer = z.object({ data: z.array(z.object({ value: z.coerce.number().min(0).max(100), timestamp: z.coerce.number().int().positive() })) });

export type FetchJson = (url: string) => Promise<unknown>;
export type FearGreedSource = () => Promise<FearGreedPoint[]>;

const fetchJson: FetchJson = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(t(FAILED, { status: response.status }));
  return response.json();
};

// The whole history of the index, oldest first, from alternative.me (free, no key): asked at most once an hour, the
// last answer kept when the site fails, one request at a time.
export function createFearGreed(get: FetchJson = fetchJson, now: () => number = Date.now): FearGreedSource {
  let held: { at: number; points: FearGreedPoint[] } | null = null;
  let asking: Promise<FearGreedPoint[]> | null = null;
  const ask = async () => {
    try {
      const { data } = Answer.parse(await get(SOURCE));
      const points = data.map((day) => ({ time: day.timestamp * SECOND_MS, value: day.value })).sort((a, b) => a.time - b.time);
      held = { at: now(), points };
      return points;
    } catch (failure) {
      if (held) return held.points;
      throw failure;
    } finally {
      asking = null;
    }
  };
  return async () => {
    if (held && now() - held.at < FRESH_MS) return held.points;
    asking ??= ask();
    return asking;
  };
}
