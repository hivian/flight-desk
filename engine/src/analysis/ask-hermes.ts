import { msg, t } from '../../../shared/i18n.ts';
import type { AnalysisRequest, ChartAnalysis } from '../../../shared/schemas.ts';
import { BEHIND_FAILED } from '../http.ts';
import { hermesNotifier } from '../monitor/hermes.ts';
import type { RouteTarget } from '../settings/hermes-settings.ts';
import type { AnalysisStore } from './analysis-store.ts';

export const ANALYSIS_ROUTE_MISSING = msg('Hermes ne peut pas encore répondre : ajoute le webhook des analyses dans Réglages › Hermes.');
const FUNDAMENTALS_MISSING = msg('L’analyse fondamentale demande la clé Eulerpool : ajoute-la dans Réglages › Données.');

// What Hermes receives: the request's id and what to do with it; it reads the rest through its tools. A message of
// the conversation asks for a plain answer, not the framed analysis the buttons launch.
export const analysisMessage = ({ id, symbol, period, kind, question }: ChartAnalysis) =>
  kind === 'chat'
    ? `${t('Message du trader dans la conversation sur {symbol} en {period} (id {id}) : « {question} »', { id, symbol, period, question })} ${t('Réponds-lui simplement, en quelques lignes, dans la continuité des échanges, sans refaire une analyse complète ; lis la demande avec get_analysis_request et enregistre ta réponse avec record_chart_analysis, en texte libre, dans la langue de la demande.')}`
    : `${kind === 'elliott' ? t('Analyse Elliott demandée (id {id}) : {symbol} en {period}.', { id, symbol, period }) : kind === 'fundamental' ? t('Analyse fondamentale demandée (id {id}) : {symbol}, avec les indicateurs du modèle Fonda.', { id, symbol }) : t('Analyse standard demandée (id {id}) : {symbol} en {period}, à partir du graphique tel qu’affiché.', { id, symbol, period })}${question ? ` ${t('Question du trader : « {question} »', { question })}` : ''} ` +
      t('Lis la demande avec get_analysis_request, puis enregistre ton analyse avec record_chart_analysis, dans la langue de la demande.');

// fundamentalsReady: whether Eulerpool's key is given; a desk without the reader (the tests) takes it as given.
type AskDeps = { analyses: AnalysisStore; hermes: { analysisTarget: () => RouteTarget | null }; now: () => number; fundamentalsReady?: () => boolean };
export type Asked = { analysis: ChartAnalysis } | { error: string; status: 409 | typeof BEHIND_FAILED };

// An analysis asked of Hermes, from the desk's buttons or from his own voice: kept as pending, then sent to his
// analysis route, signed. Not received, never answered: the request is not kept to wait for nothing.
export async function askHermes({ analyses, hermes, now, fundamentalsReady = () => true }: AskDeps, request: AnalysisRequest): Promise<Asked> {
  // A fundamental analysis reads Eulerpool's quarters: without its key, Hermes would have nothing to read.
  if (request.kind === 'fundamental' && !fundamentalsReady()) return { error: t(FUNDAMENTALS_MISSING), status: 409 };
  const target = hermes.analysisTarget();
  if (!target) return { error: t(ANALYSIS_ROUTE_MISSING), status: 409 };
  const analysis = analyses.create(request, now());
  try {
    analyses.sent(analysis.id, await hermesNotifier(target, now)({ key: `analysis:${analysis.id}`, message: analysisMessage(analysis) }));
  } catch (failure) {
    analyses.remove(analysis.id);
    return { error: t('Hermes n’a pas reçu la demande : {error}', { error: failure instanceof Error ? failure.message : String(failure) }), status: BEHIND_FAILED };
  }
  return { analysis };
}
