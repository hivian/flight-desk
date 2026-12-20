import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import type { CoachingKind, CoachingNote } from '../../../shared/schemas.ts';
import { dateFormat } from '../format.ts';
import { LoadState, Segmented, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { VOICE_KEY } from '../voice/use-voice.ts';

const WRITTEN = dateFormat({ weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
export const NOTE_KIND: Record<CoachingKind, string> = translated({ weekly: msg('Analyse de la semaine'), note: msg('Note'), conversation: msg('Conversation') });

type Filter = 'all' | CoachingKind;
const FILTERS: { value: Filter; label: string }[] = translated([
  { value: 'all', label: msg('Tout') },
  { value: 'weekly', label: msg('Semaines') },
  { value: 'conversation', label: msg('Conversations') },
  { value: 'note', label: msg('Autres') },
]);

// One note of Hermes: its kind, when, the stock it is about (a click opens its chart), and its text.
export function NoteEntry({ note, onSymbol }: { note: CoachingNote; onSymbol?: (symbol: string) => void }) {
  return (
    <li className="border-l-2 border-rule-strong pl-4">
      <p className="flex flex-wrap items-center gap-x-2 text-2xs text-muted">
        <span>
          <span className="font-bold text-ink-2">{NOTE_KIND[note.kind]}</span>, {WRITTEN.format(note.writtenAt)}
        </span>
        {note.symbol &&
          (onSymbol ? (
            <button type="button" onClick={() => onSymbol(note.symbol!)} title={t('Ouvrir le graphique de {symbol}', { symbol: note.symbol })} className="rounded-control border border-rule px-1.5 font-bold text-ink-2 hover:text-ink">
              {note.symbol}
            </button>
          ) : (
            <span className="font-bold text-ink-2">{note.symbol}</span>
          ))}
      </p>
      <p className="mt-1.5 max-w-prose whitespace-pre-wrap text-ink">{note.body}</p>
    </li>
  );
}

// Everything Hermes wrote for the trader, newest first, in one place: his analysis of each week, the notes of the
// conversations at the desk the trader asked him to keep, and his other notes (the daily signal, the weekly dossier's
// stocks, the observation month's report). A note about a stock carries it, and also shows in Hermes' window on it.
export function JournalView({ onSymbol }: { onSymbol: (symbol: string) => void }) {
  const { data: all, error } = useEngineData<CoachingNote[]>(API.coaching);
  const [filter, setFilter] = useState<Filter>('all');
  if (!all) return <LoadState error={error && t('Notes non chargées : {error}', { error })} waiting={t('Chargement du journal…')} />;
  const notes = filter === 'all' ? all : all.filter((note) => note.kind === filter);
  return (
    <div className="min-h-0 overflow-auto px-4 pt-5 pb-6 desk:px-8">
      <div className="mx-auto max-w-4xl">
        <ViewHeader title={t('Journal de Hermes')}>
          {t('Ce que Hermes écrit pour toi, les plus récentes d’abord : son analyse de chaque semaine, les notes de vos conversations au desk ({key}) quand tu les lui demandes, et ses autres notes. Une note sur un titre ouvre son graphique.', { key: VOICE_KEY })}
        </ViewHeader>
        <Segmented label={t('Notes montrées')} options={FILTERS} value={filter} onChange={setFilter} size="sm" className="mb-5 w-[26rem] max-desk:w-full" />
        {notes.length === 0 ? (
          <p className="max-w-prose text-ink-2">
            {filter === 'conversation'
              ? t('Pas encore de note de conversation. Pendant une conversation au desk, demande à Hermes de la résumer ou d’en faire une note : elle arrive ici.')
              : t('Pas encore de note. Hermes écrit ici son analyse de la semaine, ses notes de coaching et celles de vos conversations.')}
          </p>
        ) : (
          <ol className="grid gap-6">
            {notes.map((note) => (
              <NoteEntry key={note.id} note={note} onSymbol={onSymbol} />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
