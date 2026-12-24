import { t } from '../../../shared/text.ts';
import type { AnalysisRequest, ChartAnalysis } from '../../../shared/schemas.ts';
import { BEHIND_FAILED } from '../http.ts';
import { hermesNotifier } from '../monitor/hermes.ts';
import type { RouteTarget } from '../settings/hermes-settings.ts';
import type { AnalysisStore } from './analysis-store.ts';

export const ANALYSIS_ROUTE_MISSING = 'Hermes cannot answer yet: add the analysis webhook in Settings › Hermes.';
const FUNDAMENTALS_MISSING = 'A fundamental analysis needs the Eulerpool key: add it in Settings › Data.';

// What Hermes receives: the request's id and what to do with it; it reads the rest through its tools. A message of
// the conversation asks for a plain answer, not the framed analysis the buttons launch.
export const analysisMessage = ({ id, symbol, period, kind, question }: ChartAnalysis) =>
  kind === 'chat'
    ? `${t('The trader’s message in the conversation on {symbol} on {period} (id {id}): “{question}”', { id, symbol, period, question })} Answer plainly, in a few lines, in the continuity of the exchanges, without a full analysis again; read the request with get_analysis_request and record your answer with record_chart_analysis, as free text.`
    : `${kind === 'elliott' ? t('Elliott analysis requested (id {id}): {symbol} on {period}.', { id, symbol, period }) : kind === 'fundamental' ? t('Fundamental analysis asked (id {id}): {symbol}, with the Fonda template’s indicators.', { id, symbol }) : t('Standard analysis requested (id {id}): {symbol} on {period}, from the chart as shown.', { id, symbol, period })}${question ? ` ${t('The trader’s question: “{question}”', { question })}` : ''} ` +
      'Read the request with get_analysis_request, then record your analysis with record_chart_analysis.';

// fundamentalsReady: whether Eulerpool's key is given; a desk without the reader (the tests) takes it as given.
type AskDeps = { analyses: AnalysisStore; hermes: { analysisTarget: () => RouteTarget | null }; now: () => number; fundamentalsReady?: () => boolean };
export type Asked = { analysis: ChartAnalysis } | { error: string; status: 409 | typeof BEHIND_FAILED };

// An analysis asked of Hermes, from the desk's buttons or from his own voice: kept as pending, then sent to his
// analysis route, signed. Not received, never answered: the request is not kept to wait for nothing.
export async function askHermes({ analyses, hermes, now, fundamentalsReady = () => true }: AskDeps, request: AnalysisRequest): Promise<Asked> {
  // A fundamental analysis reads Eulerpool's quarters: without its key, Hermes would have nothing to read.
  if (request.kind === 'fundamental' && !fundamentalsReady()) return { error: FUNDAMENTALS_MISSING, status: 409 };
  const target = hermes.analysisTarget();
  if (!target) return { error: ANALYSIS_ROUTE_MISSING, status: 409 };
  const analysis = analyses.create(request, now());
  try {
    analyses.sent(analysis.id, await hermesNotifier(target, now)({ key: `analysis:${analysis.id}`, message: analysisMessage(analysis) }));
  } catch (failure) {
    analyses.remove(analysis.id);
    return { error: t('Hermes did not receive the request: {error}', { error: failure instanceof Error ? failure.message : String(failure) }), status: BEHIND_FAILED };
  }
  return { analysis };
}
