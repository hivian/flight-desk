import { describe, expect, it } from 'vitest';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import { analysisBrief, analysisToDiscord, analysisToPhone } from './analysis-notice.ts';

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
  answer: ['NVDA finit sa quatrième vague : biais haussier à trois semaines.', '## En bref', '- Repli en zigzag, pas en impulsion.', '- Volume sous sa moyenne.', '## Niveaux', '- 104,90 — invalidation', '- 128–131 — extension', '## Scénarios', '- Haussier : clôture au-dessus de 115,20.', '## Détail', 'EWO −2,1.'].join('\n'),
  bias: 'haussier',
  outcome: { closeAt: null, close5: null, close20: null, benchmarkAt: null, benchmark5: null, benchmark20: null, planHit: null },
  chosenIndicators: [],
  drawingIds: [],
  plan: null,
  requestedAt: 0,
  answeredAt: 1,
};

describe('analysis notice', () => {
  it('reads whether to tell Discord from the preference, not from garbage', () => {
    expect(analysisToDiscord({ analysisDiscord: true })).toBe(true);
    expect(analysisToDiscord({ analysisDiscord: false })).toBe(false);
    expect(analysisToDiscord(undefined)).toBe(false);
    expect(analysisToDiscord({ analysisDiscord: ['NVDA'] })).toBe(false);
  });

  it('reads the analyses aloud on the phone until the trader unticks it', () => {
    expect(analysisToPhone(undefined)).toBe(true);
    expect(analysisToPhone({ analysisDiscord: true })).toBe(true);
    expect(analysisToPhone({ analysisPhone: false })).toBe(false);
  });

  it('briefs the analysis for Discord: title with the bias, the verdict, « En bref » and « Niveaux » only, cut under 2 000 characters', () => {
    const brief = analysisBrief(analysis);
    expect(brief.split('\n')).toEqual([
      '**Analyse de NVDA en 1D : haussier**',
      'NVDA finit sa quatrième vague : biais haussier à trois semaines.',
      '**En bref**',
      '- Repli en zigzag, pas en impulsion.',
      '- Volume sous sa moyenne.',
      '**Niveaux**',
      '- 104,90 — invalidation',
      '- 128–131 — extension',
      'La suite dans la bulle de Hermes, sur le poste.',
    ]);
    const long = analysisBrief({ ...analysis, bias: null, answer: `Verdict.\n## En bref\n${'- longue ligne\n'.repeat(300)}` });
    expect(long.length).toBeLessThanOrEqual(1800);
    expect(long.endsWith('…')).toBe(true);
    expect(long.startsWith('**Analyse de NVDA en 1D : sans biais**')).toBe(true);
  });
});
