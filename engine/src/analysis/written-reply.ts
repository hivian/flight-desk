import { t } from '../../../shared/text.ts';
import type { ChartAnalysis, ChartView } from '../../../shared/schemas.ts';
import type { Screen } from '../mcp/analysis-tools.ts';
import { DESK_CLOCK } from '../mcp/common.ts';
import type { DeskVoice } from '../voice/desk-voice.ts';
import { ask, screenContext, VIEW_BARS, type HermesVoice } from '../voice/voice.ts';
import type { AnalysisStore } from './analysis-store.ts';

// Longer than any answer took: past it, the message is told unanswered.
const REPLY_TIMEOUT_MS = 5 * 60_000;

type Deps = {
  hermes: HermesVoice;
  analyses: AnalysisStore;
  // The analysis whose drawings the stock's chart shows; null, none.
  shownAnalysis: (symbol: string) => string | null;
  screen: (view: ChartView, maxRows?: number) => Promise<Screen>;
  record: (symbol: string) => string;
  deskVoice?: DeskVoice;
  onAnswer?: (analysis: ChartAnalysis) => void;
  now: () => number;
};

// A message typed to Hermes, answered by the one who talks at the desk (his desk profile), with what he has by voice: the
// chart on screen, the trader's record and the exchanges on the stock. `page`: the page it was typed on, which carries
// out what he does on the desk meanwhile, as by voice.
export function createWrittenReply({ hermes, analyses, shownAnalysis, screen, record, deskVoice, onAnswer, now }: Deps) {
  return async (analysis: ChartAnalysis, page?: string): Promise<void> => {
    const { id, symbol, period, session, visible, indicators, question, requestedAt } = analysis;
    const view: ChartView = { symbol, period, session, visible, indicators, shownAnalysis: shownAnalysis(symbol) };
    // ponytail: one page at a time has Hermes' hands; a message typed while a voice turn runs leaves them to the voice.
    const acting = page !== undefined && deskVoice?.talking() === false;
    if (acting) deskVoice?.begin(page, question, view);
    let answered: ChartAnalysis | null;
    try {
      const context = `${screenContext(await screen(view, VIEW_BARS), 'written')}\n${record(symbol)}`;
      const before = analyses.conversation(symbol, requestedAt).flatMap((past) => [
        { role: 'user' as const, content: `[${DESK_CLOCK.format(past.requestedAt)}, on ${past.period}${past.kind === 'chat' ? '' : `, ${past.kind} analysis asked`}] ${past.question}`.trim() },
        { role: 'assistant' as const, content: past.answer ?? '' },
      ]);
      let answer = '';
      for await (const piece of ask(hermes, [{ role: 'system', content: context }, ...before, { role: 'user', content: question }], AbortSignal.timeout(REPLY_TIMEOUT_MS))) answer += piece;
      if (!answer.trim()) throw new Error('empty answer');
      // A conversation, not a call on the stock: no bias, nothing to score.
      answered = analyses.record(id, { answer: answer.trim(), bias: null, chosenIndicators: [], drawingIds: [], plan: null }, now());
    } catch (failure) {
      answered = analyses.fail(id, t('Hermes did not answer: {error}', { error: failure instanceof Error ? failure.message : String(failure) }), now());
    } finally {
      if (acting) deskVoice?.end(page);
    }
    // Null once the trader deleted it meanwhile.
    if (answered) onAnswer?.(answered);
  };
}
export type WrittenReply = ReturnType<typeof createWrittenReply>;
