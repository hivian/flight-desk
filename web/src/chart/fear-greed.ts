import { API } from '../../../shared/api.ts';
import type { FearGreedPoint } from '../../../shared/fear-greed.ts';
import { getJson } from '../api.ts';

// The crypto Fear & Greed Index, asked again after an hour: it changes once a day, and the desk stays open for days.
// ponytail: a failure is kept for the hour too.
const FRESH_MS = 60 * 60_000;
let loaded: { at: number; points: Promise<FearGreedPoint[] | null> } | null = null;
export function fearGreedPoints(): Promise<FearGreedPoint[] | null> {
  if (!loaded || Date.now() - loaded.at > FRESH_MS) loaded = { at: Date.now(), points: getJson<FearGreedPoint[]>(API.fearGreed).catch(() => null) };
  return loaded.points;
}
