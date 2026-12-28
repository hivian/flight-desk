import { useEffect, useState } from 'react';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { NOTE_LABEL } from '../../../shared/copy.ts';
import { noteText } from '../../../shared/note-form.ts';
import type { CoachingNote, JournalRead } from '../../../shared/schemas.ts';
import { listen } from '../api.ts';
import { dateFormat } from '../format.ts';
import { Markdown } from '../Markdown.tsx';
import { LoadState, Segmented, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { t } from '../../../shared/text.ts';

const WRITTEN = dateFormat({ weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// The journal's sections besides All. A note about one stock (the Sunday notes on the account's stocks) is in By stock;
// a note about none (Hermes set up, a correction) in Conversations.
type Section = 'signal' | 'stock' | 'review' | 'conversation';
export const sectionOf = (note: Pick<CoachingNote, 'kind' | 'symbol'>): Section =>
  note.kind === 'note' ? (note.symbol ? 'stock' : 'conversation') : note.kind === 'weekly' || note.kind === 'review' ? 'review' : note.kind;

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
const FILTERS: { value: JournalFilter; label: string; empty: string }[] = [
  { value: 'all', label: 'All', empty: 'No note yet. This is where Hermes writes his daily signal, his notes by stock, his reviews and the summaries of your conversations.' },
  { value: 'signal', label: 'Signals', empty: 'No signal yet. Every trading morning, Hermes flags what stands out among your positions and lists, or tells you nothing does.' },
  { value: 'stock', label: 'By stock', empty: 'No note by stock yet. Every Sunday evening, Hermes writes one on each stock you held or traded that week on your live account.' },
  { value: 'review', label: 'Reviews', empty: 'No review yet. Hermes writes one every Friday evening, and one when your observation month ends.' },
  { value: 'conversation', label: 'Conversations', empty: 'No conversation note yet. Ask Hermes to sum up a conversation and his note lands here.' },
];

// One note of Hermes: its kind in its section's colour, when, the stock it is about (a click opens its chart), and its text.
// `fresh`: not read yet when the journal opened.
export function NoteEntry({ note, onSymbol, fresh = false }: { note: CoachingNote; onSymbol?: (symbol: string) => void; fresh?: boolean }) {
  const tone = TONE[sectionOf(note)];
  return (
    <li className={`border-l-2 pl-4 ${tone.rule}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted">
        <span className={`rounded-full border px-2 font-bold ${tone.badge}`}>{NOTE_LABEL[note.kind === 'note' && note.symbol ? 'stock' : note.kind]}</span>
        <span>{WRITTEN.format(note.writtenAt)}</span>
        {fresh && <span className="rounded-full bg-rule px-2 font-bold text-ink">New</span>}
        {note.symbol &&
          (onSymbol ? (
            <button type="button" onClick={() => onSymbol(note.symbol!)} title={t('Open the chart of {symbol}', { symbol: note.symbol })} className="touch flex items-center font-bold text-ink-2 hover:text-ink max-desk:-my-2.5">
              {/* The frame hugs the ticker: a finger's 44 px stay around it, unseen, and push nothing away. */}
              <span className="rounded-control border border-rule px-1.5">{note.symbol}</span>
            </button>
          ) : (
            <span className="font-bold text-ink-2">{note.symbol}</span>
          ))}
      </p>
      <div className="mt-1.5 max-w-prose">
        <Markdown text={noteText(note)} tone="text-ink" />
      </div>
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
  if (!all) return <LoadState error={error && t('Notes not loaded: {error}', { error })} waiting="Loading the journal…" />;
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
        <ViewHeader title="Hermes’ journal" />
        <Segmented label="Notes shown" options={options} value={filter} onChange={onFilter} size="sm" className="mb-5 w-[40rem] max-desk:w-full" />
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
