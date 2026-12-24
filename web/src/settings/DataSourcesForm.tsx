import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { DataKeysChange, DataSourcesStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { useEngineData } from '../use-engine.ts';

// What each optional source adds, and its free plan, as docs/OPERATIONS.md's table says.
const ALPACA = {
  adds: 'The Simulation, a practice account on real US stock prices (15 minutes delayed), and the News tab, with Benzinga headlines on your positions and lists.',
  free: 'A free account is enough: US stocks only, 30 streaming symbols, 200 requests a minute.',
  where: 'https://alpaca.markets',
};
const FUNDAMENTALS = {
  adds: 'Hermes’ fundamental analysis, ratios and margins on the chart, earnings, dividend and split dates, and earnings alerts.',
  free: 'Free, no card needed: 1,000 requests a month. A stock takes 9, then is kept for a week.',
  where: 'https://eulerpool.com/developers',
};

// A source turned on or off here: the rest of the page (the analysis menu) learns it at once.
const CHANGED = 'desk:data-sources';
export function useDataSources(): DataSourcesStatus | null {
  const [status, setStatus] = useState<DataSourcesStatus | null>(null);
  useEffect(() => {
    void getJson<DataSourcesStatus>(API.dataSettings).then(setStatus, () => undefined);
    const changed = (event: Event) => setStatus((event as CustomEvent<DataSourcesStatus>).detail);
    window.addEventListener(CHANGED, changed);
    return () => window.removeEventListener(CHANGED, changed);
  }, []);
  return status;
}

// The keys of the optional data sources, Alpaca's (the Simulation, the news) and Eulerpool's
// (fundamentals): each adds a feature, the desk runs without them. Entered here, kept by the engine and taken at once
// (Alpaca's once tried on its market data); never shown again. only: one of the two, where a page asks for it alone.
// forSimulation: Alpaca's keys asked under the Simulation picked at the setup, which says itself what it is.
export function DataSourcesForm({ only, forSimulation = false }: { only?: 'alpaca' | 'eulerpool'; forSimulation?: boolean }) {
  const { data: status, error, set, fail } = useEngineData<DataSourcesStatus>(API.dataSettings);
  const send = (change: DataKeysChange) =>
    putJson<DataSourcesStatus>(API.dataSettings, change).then(
      (next) => {
        set(next);
        window.dispatchEvent(new CustomEvent(CHANGED, { detail: next }));
      },
      (failure: unknown) => Promise.reject(new Error(errorText(failure))),
    );
  if (error) return <p className="text-sm text-critical-ink">{error}</p>;
  if (!status) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className={`grid gap-4 ${only ? '' : 'desk:grid-cols-2'}`}>
      {only !== 'eulerpool' && (
        <Source
          title={forSimulation ? 'Alpaca keys' : 'Alpaca: US prices and news'}
          adds={forSimulation ? 'They also bring the News tab, with Benzinga headlines on your positions and lists.' : ALPACA.adds}
          free={forSimulation ? 'A free account is enough. The keys stay on your machine.' : ALPACA.free}
          where={ALPACA.where}
          whereLabel="Open a free account"
          configured={status.news.configured}
          state={status.news.configured ? newsState(status.news) : null}
          fields={[
            { name: 'key', label: 'Key ID', shown: true },
            { name: 'secret', label: 'Secret Key' },
          ]}
          needed={forSimulation}
          onSave={(values) => send({ alpaca: { key: values.key!, secret: values.secret! } })}
          onRemove={() => send({ alpaca: null })}
          onFail={fail}
        />
      )}
      {only !== 'alpaca' && (
        <Source
          title="Fundamentals (Eulerpool)"
          adds={FUNDAMENTALS.adds}
          free={FUNDAMENTALS.free}
          where={FUNDAMENTALS.where}
          configured={status.fundamentals.configured}
          state={null}
          fields={[{ name: 'key', label: 'API key' }]}
          onSave={(values) => send({ eulerpool: values.key! })}
          onRemove={() => send({ eulerpool: null })}
          onFail={fail}
        />
      )}
    </div>
  );
}

const newsState = ({ state, problem }: DataSourcesStatus['news']) =>
  state === 'live' ? null : problem ? t('Offline: {problem}', { problem }) : 'Connecting to the feed…';

// The cards on a setup step: its one button, `goOn`, saves them, each giving here its save, true once there is nothing
// left to save in it. Null outside the setup, where each card has its own Save.
export const StepSaves = createContext<{ saves: Set<() => Promise<boolean>>; goOn: () => void } | null>(null);

type SourceProps = {
  title: string;
  adds: string;
  free?: string;
  where?: string;
  whereLabel?: string;
  // A line of its own, under the link.
  note?: ReactNode;
  configured: boolean;
  // A word on its state beyond set or not (the news stream offline); null when nothing to add.
  state: string | null;
  // Shown as typed, not hidden (a login, a key's public half); kept as typed, not trimmed (a password).
  fields: { name: string; label: string; shown?: boolean; asTyped?: boolean }[];
  changeLabel?: string;
  // What its lamp says once given: 'On' by default.
  given?: string;
  // The card's own button, outside the setup.
  action?: string;
  // The setup's step cannot do without it: left empty, the browser points at it, and Enter presses the step's button.
  needed?: boolean;
  // Why what was given did not work, found after it was taken.
  failure?: string | null;
  // Resolved false: under way, a setup step stays on it.
  onSave: (values: Record<string, string>) => Promise<unknown>;
  // Given while what is kept did not work: tried again as it is.
  onRetry?: () => Promise<unknown>;
  // Absent: what is kept cannot be taken off, only changed.
  onRemove?: () => Promise<unknown>;
  onFail: (failure: unknown) => void;
};

// One set of credentials given in the page, never shown again: also the IBKR login and Hermes' keys of StackForms.
export function Source({ title, adds, free, where, whereLabel, note, configured, state, fields, changeLabel, given = 'On', action, needed = false, failure = null, onSave, onRetry, onRemove, onFail }: SourceProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (request: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    return request()
      .then((done) => {
        // What is no secret stays, to correct the rest alone if it is refused later.
        setValues((given) => Object.fromEntries(fields.filter(({ shown }) => shown).map(({ name }) => [name, given[name] ?? ''])));
        setEditing(false);
        return done !== false;
      })
      .catch((failure: unknown) => {
        if (failure instanceof Error) setProblem(failure.message);
        else onFail(failure);
        return false;
      })
      .finally(() => setBusy(false));
  };
  const asking = !configured || editing;
  const save = () => run(() => onSave(Object.fromEntries(fields.map(({ name, asTyped }) => [name, asTyped ? (values[name] ?? '') : (values[name] ?? '').trim()]))));
  const form = useRef<HTMLFormElement>(null);
  const step = useContext(StepSaves);
  // Nothing typed, nothing to save; a field left empty beside another, the browser points at it.
  useEffect(() => {
    if (!step) return;
    const saveTyped = async () => !asking || (!needed && fields.every(({ name }) => !values[name])) || (form.current!.reportValidity() && (await save()));
    step.saves.add(saveTyped);
    return () => void step.saves.delete(saveTyped);
  });
  let badge: ReactNode;
  if (configured) badge = <Badge tone={state ? 'warning' : 'good'}>{state ?? given}</Badge>;
  else badge = step ? null : <Badge tone="muted">Off</Badge>;

  return (
    <form
      ref={form}
      aria-label={title}
      className="grid content-start gap-3 rounded-control border border-rule p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (needed && step) step.goOn();
        else void save();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-ink">{title}</h3>
        {badge}
      </div>
      <p className="text-2xs text-ink-2">{adds}</p>
      {(free ?? where) && (
        <p className="text-2xs text-muted">
          {free}{' '}
          {where && (
            <a href={where} target="_blank" rel="noreferrer" className="text-set underline">
              {whereLabel ?? 'Get a key'}
            </a>
          )}
        </p>
      )}
      {note && <p className="text-2xs text-muted">{note}</p>}
      {asking && (
        <fieldset disabled={busy} className="grid gap-2">
          {fields.map(({ name, label, shown }) => (
            <label key={name} className="grid gap-1">
              <span className="text-2xs text-ink-2">{label}</span>
              <input
                type={shown ? 'text' : 'password'}
                autoComplete={shown ? 'off' : 'new-password'}
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                required
                value={values[name] ?? ''}
                onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
                className="field w-full px-2 py-1.5 font-mono text-xs"
              />
            </label>
          ))}
        </fieldset>
      )}
      {(problem ?? failure) && (
        <p role="alert" className="text-2xs text-critical-ink">
          {problem ?? failure}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {asking ? (
          <>
            <button type="submit" hidden={step !== null} disabled={busy} className="btn btn-primary btn-sm">
              {busy ? 'Saving…' : (action ?? 'Save')}
            </button>
            {configured && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => (setValues({}), setEditing(false))}>
                Cancel
              </button>
            )}
          </>
        ) : (
          <>
            {onRetry && (
              <button type="button" disabled={busy} className="btn btn-primary btn-sm" onClick={() => void run(onRetry)}>
                Try again
              </button>
            )}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>
              {changeLabel ?? 'Change the key'}
            </button>
            {onRemove && (
              <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => void run(onRemove).then((gone) => gone && setValues({}))}>
                Remove
              </button>
            )}
          </>
        )}
      </div>
    </form>
  );
}

const BADGE_TONE = { good: 'border-good/50 text-good-ink', warning: 'border-warning/50 text-warning', muted: 'border-rule text-muted' };
function Badge({ tone, children }: { tone: keyof typeof BADGE_TONE; children: ReactNode }) {
  return <span className={`rounded-full border px-2 py-0.5 text-2xs ${BADGE_TONE[tone]}`}>{children}</span>;
}
