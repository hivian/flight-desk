import { API } from '../../../shared/api.ts';
import type { CoachingKind, CoachingNote } from '../../../shared/schemas.ts';
import { dateFormat } from '../format.ts';
import { LoadState, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { VOICE_KEY } from '../voice/use-voice.ts';

const WRITTEN = dateFormat({ weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const NOTE_KIND: Record<CoachingKind, string> = translated({ weekly: msg('Analyse de la semaine'), note: msg('Note'), conversation: msg('Conversation') });

// What Hermes wrote for the trader, newest first: its analysis of each week, from the week's trades and the rules, and its other notes, the assessment of a month of observation among them.
// With `conversations`, the notes he wrote of the talks at the desk (Cmd+E) when the trader asked for one, alone.
export function HermesNotesView({ conversations = false }: { conversations?: boolean }) {
  const { data: all, error } = useEngineData<CoachingNote[]>(API.coaching);
  if (!all) return <LoadState error={error && t('Notes non chargées : {error}', { error })} waiting={t('Chargement des notes de Hermes…')} />;
  const notes = all.filter((note) => (note.kind === 'conversation') === conversations);
  return (
    <div className="min-h-0 overflow-auto px-4 pt-5 pb-6 desk:px-8">
      <div className="mx-auto max-w-4xl">
        {conversations ? (
          <ViewHeader title={t('Conversations avec Hermes')}>{t('Ce que Hermes a noté de vos conversations au desk ({key}), quand tu le lui as demandé, les plus récentes d’abord.', { key: VOICE_KEY })}</ViewHeader>
        ) : (
          <ViewHeader title={t('Notes de Hermes')}>
                {t("Son analyse de chaque semaine, d'après tes trades et tes règles, et ses autres notes, les plus récentes d'abord.")}
          </ViewHeader>
        )}
        {notes.length === 0 ? (
          <p className="max-w-prose text-ink-2">
            {conversations
              ? t('Pas encore de note de conversation. Pendant une conversation au desk, demande à Hermes de la résumer ou d’en faire une note : elle arrive ici.')
              : t('Pas encore de note. Hermes écrit ici son analyse de la semaine et ses notes de coaching.')}
          </p>
        ) : (
          <ol className="grid gap-6">
            {notes.map((note) => (
              <li key={note.id} className="border-l-2 border-rule-strong pl-4">
                <p className="text-2xs text-muted">
                  <span className="font-bold text-ink-2">{NOTE_KIND[note.kind]}</span>, {WRITTEN.format(note.writtenAt)}
                </p>
                <p className="mt-1.5 max-w-prose whitespace-pre-wrap text-ink">{note.body}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
