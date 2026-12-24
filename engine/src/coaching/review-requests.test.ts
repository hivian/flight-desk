import { describe, expect, it } from 'vitest';
import { OBSERVATION_KEY_PREFIX, observationRequest } from './review-requests.ts';

describe('observation request', () => {
  it("asks Hermes once for its assessment of the window, its dates in Paris, keyed by the window's start", () => {
    const window = { since: Date.UTC(2026, 10, 12, 23), until: Date.UTC(2026, 11, 12, 23) };
    const request = observationRequest(window);
    expect(request.key).toBe(`${OBSERVATION_KEY_PREFIX}${window.since}`);
    expect(request.message).toMatch(/November 13, 2026 to December 13, 2026/);
    expect(request.message).toMatch(/Read get_observation_report \(including the limits changed during the period and their reasons\), then list_trades over the period\./);
    expect(request.message).toMatch(/Write your review with record_coaching_note \(kind review\): a psychological view \(impulsiveness, position sizes, stops respected, runs after a loss, limits raised along the way\) and a technical one \(exits, R\), citing the trades\./);
    expect(request.message).toMatch(/Write your review with record_coaching_note \(kind review\): a psychological view \(impulsiveness, position sizes, stops respected, runs after a loss, limits raised along the way\) and a technical one \(exits, R\), citing the trades\./);
    expect(request.message).toMatch(/End with the limits you would set \(risk per trade, day loss, trades per day, open risk\) with their value, and propose the process rules that follow with propose_rule\./);
  });
});
