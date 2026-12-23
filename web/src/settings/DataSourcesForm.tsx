import { useEffect, useState, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { msg, t } from '../../../shared/i18n.ts';
import type { DataKeysChange, DataSourcesStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { useEngineData } from '../use-engine.ts';

// What each optional source adds, and its free plan, as docs/OPERATIONS.md's table says.
const ALPACA = {
  adds: msg('La Simulation : un compte d’entraînement sur les vrais cours des actions US, différés de 15 min. Aussi l’onglet News (les titres Benzinga de tes positions et de tes listes).'),
  free: msg('Un compte Alpaca gratuit suffit : actions US seulement, 30 valeurs en direct, 200 requêtes par minute. Les clés restent sur le moteur du poste, jamais dans le navigateur.'),
  where: 'https://alpaca.markets',
};
const FUNDAMENTALS = {
  adds: msg('L’analyse fondamentale de Hermes, les indicateurs fondamentaux du graphique (PER, rendement FCF, croissance, marges), les résultats, dividendes et divisions, et les alertes de résultats.'),
  free: msg('Gratuit : 1 000 requêtes par mois, sans carte ; une valeur en coûte 9 et reste gardée une semaine.'),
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
export function DataSourcesForm({ only }: { only?: 'alpaca' | 'eulerpool' }) {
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
  if (!status) return <p className="text-sm text-muted">{t('Chargement…')}</p>;
  return (
    <div className={`grid gap-4 ${only ? '' : 'desk:grid-cols-2'}`}>
      {only !== 'eulerpool' && (
        <Source
          title={t('Alpaca : cours US et news')}
          adds={t(ALPACA.adds)}
          free={t(ALPACA.free)}
          where={ALPACA.where}
          whereLabel={t('Ouvrir un compte gratuit')}
          configured={status.news.configured}
          state={status.news.configured ? newsState(status.news) : null}
          fields={[
            { name: 'key', label: t('Identifiant de clé (Key ID)') },
            { name: 'secret', label: t('Clé secrète (Secret Key)') },
          ]}
          onSave={(values) => send({ alpaca: { key: values.key!, secret: values.secret! } })}
          onRemove={() => send({ alpaca: null })}
          onFail={fail}
        />
      )}
      {only !== 'alpaca' && (
        <Source
          title={t('Fondamentaux (Eulerpool)')}
          adds={t(FUNDAMENTALS.adds)}
          free={t(FUNDAMENTALS.free)}
          where={FUNDAMENTALS.where}
          configured={status.fundamentals.configured}
          state={null}
          fields={[{ name: 'key', label: t('Clé d’API') }]}
          onSave={(values) => send({ eulerpool: values.key! })}
          onRemove={() => send({ eulerpool: null })}
          onFail={fail}
        />
      )}
    </div>
  );
}

const newsState = ({ state, problem }: DataSourcesStatus['news']) =>
  state === 'live' ? null : problem ? t('Hors ligne : {problem}', { problem }) : t('Connexion au flux…');

type Field = { name: string; label: string; shown?: boolean; asTyped?: boolean; optional?: boolean; options?: { value: string; label: string; hint?: ReactNode }[] };
type SourceProps = {
  title: string;
  adds: string;
  free?: string;
  where?: string;
  whereLabel?: string;
  configured: boolean;
  // A word on its state beyond set or not (the news stream offline); null when nothing to add.
  state: string | null;
  // Shown as typed, not hidden (a login); kept as typed, not trimmed (a password); one of `options`, the first unless
  // chosen. A function: the fields depend on what is chosen in them.
  fields: Field[] | ((values: Record<string, string>) => Field[]);
  changeLabel?: string;
  onSave: (values: Record<string, string>) => Promise<unknown>;
  // Absent: what is kept cannot be taken off, only changed.
  onRemove?: () => Promise<unknown>;
  onFail: (failure: unknown) => void;
};

// One set of credentials given in the page, never shown again: also the IBKR login and Hermes' keys of StackForms.
export function Source({ title, adds, free, where, whereLabel, configured, state, fields: fieldsOf, changeLabel, onSave, onRemove, onFail }: SourceProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = typeof fieldsOf === 'function' ? fieldsOf(values) : fieldsOf;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (request: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    request()
      .then(() => {
        setValues({});
        setEditing(false);
      })
      .catch((failure: unknown) => (failure instanceof Error ? setProblem(failure.message) : onFail(failure)))
      .finally(() => setBusy(false));
  };
  const asking = !configured || editing;
  let badge: ReactNode;
  if (configured) badge = <Badge tone={state ? 'warning' : 'good'}>{state ?? t('Active')}</Badge>;
  else badge = <Badge tone="muted">{t('Désactivée')}</Badge>;

  return (
    <form
      aria-label={title}
      className="grid content-start gap-3 rounded-control border border-rule p-4"
      onSubmit={(event) => {
        event.preventDefault();
        run(() => onSave(Object.fromEntries(fields.map(({ name, asTyped, options }) => [name, asTyped ? (values[name] ?? '') : (values[name] ?? options?.[0]?.value ?? '').trim()]))));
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
              {whereLabel ?? t('Créer une clé')}
            </a>
          )}
        </p>
      )}
      {asking && (
        <fieldset disabled={busy} className="grid gap-2">
          {fields.map(({ name, label, shown, optional, options }) => (
            <label key={name} className="grid gap-1">
              <span className="text-2xs text-ink-2">{label}</span>
              {options ? (
                <select value={values[name] ?? options[0]?.value} onChange={(event) => setValues({ [name]: event.target.value })} className="touch field w-full px-2 py-1.5">
                  {options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={shown ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  required={!optional}
                  value={values[name] ?? ''}
                  onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
                  className="field px-2 py-1.5 font-mono text-xs"
                />
              )}
            </label>
          ))}
          {fields.map(({ name, options }) => options?.find((option) => option.value === (values[name] ?? options[0]?.value))?.hint)}
        </fieldset>
      )}
      {problem && (
        <p role="alert" className="text-2xs text-critical-ink">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {asking ? (
          <>
            <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
              {busy ? t('Enregistrement…') : t('Enregistrer')}
            </button>
            {configured && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(false)}>
                {t('Annuler')}
              </button>
            )}
          </>
        ) : (
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>
              {changeLabel ?? t('Changer la clé')}
            </button>
            {onRemove && (
              <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => run(onRemove)}>
                {t('Retirer')}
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
