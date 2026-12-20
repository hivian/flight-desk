import { describe, expect, it } from 'vitest';
import { OBSERVATION_KEY_PREFIX, observationRequest } from './review-requests.ts';

describe('observation request', () => {
  it("asks Hermes once for its assessment of the window, its dates in Paris, keyed by the window's start", () => {
    const window = { since: Date.UTC(2026, 10, 12, 23), until: Date.UTC(2026, 11, 12, 23) };
    const request = observationRequest(window);
    expect(request.key).toBe(`${OBSERVATION_KEY_PREFIX}${window.since}`);
    expect(request.message).toMatch(/du 13 novembre 2026 au 13 décembre 2026/);
    expect(request.message).toMatch(/get_observation_report/);
    expect(request.message).toMatch(/limites relevées en cours de route/);
    expect(request.message).toMatch(/record_coaching_note \(kind review\)/);
    expect(request.message).toMatch(/propose_rule/);
  });
});
