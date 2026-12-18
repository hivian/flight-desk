import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createObservation } from './observation.ts';

const DAY = 24 * 3_600_000;
const START = Date.UTC(2026, 10, 2, 8);
// The window starts with its first day, midnight in Paris (UTC+1 in November).
const DAY_START = START - 9 * 3_600_000;

describe('observation window', () => {
  it('runs for the days asked, stops early on demand, and keeps the last window', () => {
    let now = START;
    const observation = createObservation(openDatabase(':memory:'), () => now);
    expect(observation.active()).toBeNull();
    observation.start(30);
    now += 3 * DAY;
    expect(observation.active()).toEqual({ since: DAY_START, until: DAY_START + 30 * DAY });
    observation.stop();
    expect(observation.active()).toBeNull();
    expect(observation.last()).toEqual({ since: DAY_START, until: START + 3 * DAY });
  });
});
