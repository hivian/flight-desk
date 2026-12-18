import { NotificationPrefs, type AnalysisBias, type ChartAnalysis } from '../../../shared/schemas.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { titled } from '../monitor/alerts.ts';

const BIAS: Record<AnalysisBias, string> = translated({ haussier: msg('haussier'), baissier: msg('baissier'), neutre: msg('neutre') });
// Discord takes 2 000 characters: the message is cut before, the desk holds the whole answer.
const BRIEF_MAX = 1800;
// The sections of the answer's fixed form sent along: « En bref » and « Niveaux »; the scenarios and the detail stay on
// the desk.
const SECTIONS_SENT = 2;

// Whether analysis results go to Discord, from the preference the page keeps; not while it is unreadable.
export const analysisToDiscord = (pref: unknown): boolean => NotificationPrefs.safeParse(pref ?? {}).data?.analysisDiscord ?? false;
// Whether the phone reads them aloud through Home Assistant; on while the preference is unreadable, as before it existed.
export const analysisToPhone = (pref: unknown): boolean => NotificationPrefs.safeParse(pref ?? {}).data?.analysisPhone ?? true;

// Hermes' analysis as a Discord message: its title with the bias, the verdict line, the first sections of its answer.
export function analysisBrief({ symbol, period, bias, answer }: ChartAnalysis): string {
  const lines = (answer ?? '').split('\n').map((line) => line.trim());
  const verdict = lines.find((line) => line !== '' && !line.startsWith('#')) ?? '';
  const body: string[] = [];
  let sections = 0;
  for (const line of lines.slice(lines.indexOf(verdict) + 1)) {
    if (/^##\s/.test(line)) {
      if (++sections > SECTIONS_SENT) break;
      body.push(`**${line.replace(/^##\s+/, '')}**`);
    } else if (sections > 0 && line !== '') body.push(line);
  }
  const text = titled(t('Analyse de {symbol} en {period} : {bias}', { symbol, period, bias: bias ? BIAS[bias] : t('sans biais') }), verdict, ...body, t('La suite dans la bulle de Hermes, sur le poste.'));
  return text.length > BRIEF_MAX ? `${text.slice(0, BRIEF_MAX - 1)}…` : text;
}
