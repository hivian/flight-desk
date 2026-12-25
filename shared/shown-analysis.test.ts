import { expect, it } from 'vitest';
import type { ChartAnalysis } from './schemas.ts';
import { shownAnalysisOf } from './shown-analysis.ts';

const analysis = (id: string, answeredAt: number, drawingIds = [`${id}-line`]) => ({ id, status: 'done', answeredAt, drawingIds }) as unknown as ChartAnalysis;

it('shows the last analysis answered, not the last asked, when two answers cross', () => {
  // The newest asked first: a long one asked before a short one, answered after it.
  const list = [analysis('short', 10), analysis('long', 20)];
  expect(shownAnalysisOf(undefined, list, true)).toBe('long');
  // The short one hidden, the long one then lands; the short one does not come back.
  expect(shownAnalysisOf({ id: null, at: 10 }, list, true)).toBe('long');
  expect(shownAnalysisOf({ id: null, at: 20 }, list, true)).toBeNull();
  expect(shownAnalysisOf({ id: 'short', at: 20 }, list, true)).toBe('short');
  expect(shownAnalysisOf(undefined, list, false)).toBeNull();
});
