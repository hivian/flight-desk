import { useEffect, useState } from 'react';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import type { CoachingKind, CoachingNote, JournalRead } from '../../../shared/schemas.ts';
import { listen } from '../api.ts';
import { dateFormat } from '../format.ts';
import { LoadState, Segmented, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

const WRITTEN = dateFormat({ weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// The journal's sections besides Tout. A note about one stock (the Sunday notes on the account's stocks) is in Par
// valeur; a note about none (an older one of those, a correction) shows under Tout only.
type Section = 'signal' | 'stock' | 'review' | 'conversation';
export const sectionOf = (note: CoachingNote): Section | null =>
  note.kind === 'note' ? (note.symbol ? 'stock' : null) : note.kind === 'weekly' || note.kind === 'review' ? 'review' : note.kind;

export const NOTE_LABEL: Record<CoachingKind | 'stock', string> = translated({
  weekly: msg('Revue de la semaine'),
  review: msg("Revue d'observation"),
  signal: msg('Signal du jour'),
  stock: msg('Par valeur'),
  note: msg('Note'),
  conversation: msg('Conversation'),
});
// An accent per section, from the desk's tokens and kept to their meaning: caution's amber for the signal, the day's
// irregularity worth a look; the plan's cyan for the reviews, which judge whether it was kept. Hermes' gold is too close
// to the amber to tell apart (docs/DESIGN.md): conversations in ink, the notes by stock quiet.
const TONE: Record<Section, { badge: string; rule: string; dot: string }> = {
  signal: { badge: 'border-warning/50 text-warning', rule: 'border-warning/60', dot: 'bg-warning' },
  review: { badge: 'border-set/50 text-set', rule: 'border-set/60', dot: 'bg-set' },
  conversation: { badge: 'border-ink-2/50 text-ink', rule: 'border-ink-2', dot: 'bg-ink-2' },
  stock: { badge: 'border-rule text-muted', rule: 'border-rule-strong', dot: 'bg-rule-strong' },
};

export type JournalFilter = 'all' | Section;
const FILTERS: { value: JournalFilter; label: string; empty: string }[] = translated([
  { value: 'all', label: msg('Tout'), empty: msg('Pas encore de note. Hermes écrit ici son signal du jour, une note par valeur de ton compte réel, ses revues et les notes de vos conversations.') },
  { value: 'signal', label: msg('Signaux'), empty: msg('Pas encore de signal. Chaque matin de bourse, Hermes cherche l’irrégularité du jour parmi tes positions et tes listes, ou dit que rien ne passe son filtre : son signal arrive ici.') },
  { value: 'stock', label: msg('Par valeur'), empty: msg('Pas encore de note par valeur. Chaque dimanche soir, Hermes écrit une note par valeur de ton compte réel, détenue ou tradée dans la semaine : elle arrive ici, et dans sa fenêtre sur cette valeur.') },
  { value: 'review', label: msg('Revues'), empty: msg('Pas encore de revue. Hermes écrit ici sa revue de chaque semaine, le vendredi soir, et celle de ton mois d’observation quand il se termine (vue Règles).') },
  { value: 'conversation', label: msg('Conversations'), empty: msg('Pas encore de note de conversation. Pendant une conversation au desk, demande à Hermes de la résumer ou d’en faire une note : elle arrive ici.') },
]);

// One note of Hermes: its kind in its section's colour, when, the stock it is about (a click opens its chart), and its text.
// `fresh`: not read yet when the journal opened.
export function NoteEntry({ note, onSymbol, fresh = false }: { note: CoachingNote; onSymbol?: (symbol: string) => void; fresh?: boolean }) {
  // A note about no stock, in no section, is as quiet as one about a stock.
  const tone = TONE[sectionOf(note) ?? 'stock'];
  return (
    <li className={`border-l-2 pl-4 ${tone.rule}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted">
        <span className={`rounded-full border px-2 font-bold ${tone.badge}`}>{NOTE_LABEL[note.kind === 'note' && note.symbol ? 'stock' : note.kind]}</span>
        <span>{WRITTEN.format(note.writtenAt)}</span>
        {fresh && <span className="rounded-full bg-rule px-2 font-bold text-ink">{t('Nouveau')}</span>}
        {note.symbol &&
          (onSymbol ? (
            <button type="button" onClick={() => onSymbol(note.symbol!)} title={t('Ouvrir le graphique de {symbol}', { symbol: note.symbol })} className="touch rounded-control border border-rule px-1.5 font-bold text-ink-2 hover:text-ink">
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

// Everything Hermes wrote for the trader, newest first, in one place, and by section: his daily signal, his note on
// each stock of the account, his reviews (each week's, the observation month's), and the notes of the conversations at
// the desk the trader asked him to keep. A note about a stock carries it, and also shows in Hermes' window on it.
// The notes kept while it is open come in at the top. Those not read when it opened are marked for this visit, and the
// read position (`read`, the engine's) moves on to the newest at once.
export function JournalView({ onSymbol, read, onRead, filter, onFilter }: { onSymbol: (symbol: string) => void; read: JournalRead | null; onRead: (seen: number) => void; filter: JournalFilter; onFilter: (filter: JournalFilter) => void }) {
  const { data: loaded, error } = useEngineData<CoachingNote[]>(API.coaching);
  const [arrived, setArrived] = useState<CoachingNote[]>([]);
  useEffect(() => listen<CoachingNote>(STREAM_EVENT.note, (note) => setArrived((current) => [note, ...current])), []);
  const all = loaded && [...arrived.filter((note) => !loaded.some(({ id }) => id === note.id)), ...loaded];
  const [since, setSince] = useState(read?.seen ?? null);
  useEffect(() => {
    if (since === null && read) setSince(read.seen);
  }, [read]);
  const newest = all?.reduce((top, note) => Math.max(top, note.id), 0) ?? 0;
  useEffect(() => {
    if (since !== null && read && newest > read.seen) onRead(newest);
  }, [since, newest, read?.seen]);
  if (!all) return <LoadState error={error && t('Notes non chargées : {error}', { error })} waiting={t('Chargement du journal…')} />;
  const shown = (section: JournalFilter) => (section === 'all' ? all : all.filter((note) => sectionOf(note) === section));
  const notes = shown(filter);
  const options = FILTERS.map(({ value, label }) => ({
    value,
    label: (
      <span className="inline-flex items-center gap-1.5">
        {value !== 'all' && <span aria-hidden className={`size-1.5 rounded-full ${TONE[value].dot}`} />}
        {label}
        <span className="tabular-nums">{shown(value).length}</span>
      </span>
    ),
  }));
  return (
    <div className="relative min-h-0 overflow-auto px-4 pt-5 pb-6 desk:px-8">
      <div className="mx-auto max-w-4xl">
        <ViewHeader title={t('Journal de Hermes')}>
          {t('Ce que Hermes écrit pour toi, les plus récentes d’abord ; une note sur un titre ouvre son graphique.')}
        </ViewHeader>
        <Segmented label={t('Notes montrées')} options={options} value={filter} onChange={onFilter} size="sm" className="mb-5 w-[40rem] max-desk:w-full" />
        {notes.length === 0 ? (
          <p className="max-w-prose text-ink-2">{FILTERS.find((option) => option.value === filter)!.empty}</p>
        ) : (
          <ol className="grid gap-6">
            {notes.map((note) => (
              <NoteEntry key={note.id} note={note} onSymbol={onSymbol} fresh={since !== null && note.id > since} />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
