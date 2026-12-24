import { describe, expect, it } from 'vitest';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import { analysisBrief } from './analysis-notice.ts';

const analysis: ChartAnalysis = {
  id: 'a1',
  symbol: 'NVDA',
  period: '1D',
  kind: 'elliott',
  question: '',
  indicators: [],
  visible: null,
  session: 'regular',
  status: 'done',
  answer: ['NVDA is finishing its fourth wave: bullish bias over three weeks.', '## In brief', '- A zigzag pullback, not an impulse.', '- Volume below its average.', '## Levels', '- 104.90 — invalidation', '- 128–131 — extension', '## Scenarios', '- Bullish: close above 115.20.', '## Detail', 'EWO −2.1.'].join('\n'),
  bias: 'haussier',
  outcome: { closeAt: null, close5: null, close20: null, planHit: null },
  chosenIndicators: [],
  drawingIds: [],
  plan: null,
  requestedAt: 0,
  answeredAt: 1,
};

describe('analysis notice', () => {
  it('briefs the analysis for Discord: title with the bias, the verdict, "In brief" and "Levels" only, cut under 2,000 characters', () => {
    const brief = analysisBrief(analysis);
    expect(brief.split('\n')).toEqual([
      '**Analysis of NVDA on 1D: bullish**',
      'NVDA is finishing its fourth wave: bullish bias over three weeks.',
      '**In brief**',
      '- A zigzag pullback, not an impulse.',
      '- Volume below its average.',
      '**Levels**',
      '- 104.90 — invalidation',
      '- 128–131 — extension',
      'The rest is in Hermes’ window, on the desk.',
    ]);
    const long = analysisBrief({ ...analysis, bias: null, answer: `Verdict.\n## In brief\n${'- a long line\n'.repeat(300)}` });
    expect(long.length).toBeLessThanOrEqual(1800);
    expect(long.endsWith('…')).toBe(true);
    expect(long.startsWith('**Analysis of NVDA on 1D: no bias**')).toBe(true);
  });
});
