import { useEffect, useState, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { msg, t } from '../../../shared/i18n.ts';
import type { DataKeysChange, DataSourcesStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { useEngineData } from '../use-engine.ts';

// What each optional source adds, and its free plan, as the README's table says.
const NEWS = {
  adds: msg('L’onglet News : les titres Benzinga qui font bouger les marchés, filtrés sur tes positions et tes listes.'),
  free: msg('Gratuit : news incluses, 200 requêtes par minute.'),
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

// The keys of the optional data sources, Alpaca's (news) and Eulerpool's (fundamentals): each adds a feature, the desk
// runs without them. Entered here, kept by the engine and taken at once; never shown again.
export function DataSourcesForm() {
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
    <div className="grid gap-4 desk:grid-cols-2">
      <Source
        title={t('News (Alpaca)')}
        adds={t(NEWS.adds)}
        free={t(NEWS.free)}
        where={NEWS.where}
        configured={status.news.configured}
        fromEnv={status.news.fromEnv}
        state={status.news.configured ? newsState(status.news) : null}
        fields={[
          { name: 'key', label: t('Identifiant de clé (Key ID)') },
          { name: 'secret', label: t('Clé secrète (Secret Key)') },
        ]}
        onSave={(values) => send({ alpaca: { key: values.key!, secret: values.secret! } })}
        onRemove={() => send({ alpaca: null })}
        onFail={fail}
      />
      <Source
        title={t('Fondamentaux (Eulerpool)')}
        adds={t(FUNDAMENTALS.adds)}
        free={t(FUNDAMENTALS.free)}
        where={FUNDAMENTALS.where}
        configured={status.fundamentals.configured}
        fromEnv={status.fundamentals.fromEnv}
        state={null}
        fields={[{ name: 'key', label: t('Clé d’API') }]}
        onSave={(values) => send({ eulerpool: values.key! })}
        onRemove={() => send({ eulerpool: null })}
        onFail={fail}
      />
    </div>
  );
}

const newsState = ({ state, problem }: DataSourcesStatus['news']) =>
  state === 'live' ? null : problem ? t('Hors ligne : {problem}', { problem }) : t('Connexion au flux…');

type SourceProps = {
  title: string;
  adds: string;
  free: string;
  where: string;
  configured: boolean;
  fromEnv: boolean;
  // A word on its state beyond set or not (the news stream offline); null when nothing to add.
  state: string | null;
  fields: { name: string; label: string }[];
  onSave: (values: Record<string, string>) => Promise<unknown>;
  onRemove: () => Promise<unknown>;
  onFail: (failure: unknown) => void;
};

function Source({ title, adds, free, where, configured, fromEnv, state, fields, onSave, onRemove, onFail }: SourceProps) {
  const [values, setValues] = useState<Record<string, string>>({});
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
  const asking = !fromEnv && (!configured || editing);
  let badge: ReactNode;
  if (fromEnv) badge = <Badge tone="good">{t('Réglée dans .env')}</Badge>;
  else if (configured) badge = <Badge tone={state ? 'warning' : 'good'}>{state ?? t('Active')}</Badge>;
  else badge = <Badge tone="muted">{t('Désactivée')}</Badge>;

  return (
    <form
      aria-label={title}
      className="grid content-start gap-3 rounded-control border border-rule p-4"
      onSubmit={(event) => {
        event.preventDefault();
        run(() => onSave(Object.fromEntries(fields.map(({ name }) => [name, (values[name] ?? '').trim()]))));
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-ink">{title}</h3>
        {badge}
      </div>
      <p className="text-2xs text-ink-2">{adds}</p>
      <p className="text-2xs text-muted">
        {free}{' '}
        <a href={where} target="_blank" rel="noreferrer" className="text-set underline">
          {t('Créer une clé')}
        </a>
      </p>
      {asking && (
        <fieldset disabled={busy} className="grid gap-2">
          {fields.map(({ name, label }) => (
            <label key={name} className="grid gap-1">
              <span className="text-2xs text-ink-2">{label}</span>
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                value={values[name] ?? ''}
                onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
                className="field px-2 py-1.5 font-mono text-xs"
              />
            </label>
          ))}
        </fieldset>
      )}
      {problem && (
        <p role="alert" className="text-2xs text-critical-ink">
          {problem}
        </p>
      )}
      {!fromEnv && (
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
                {t('Changer la clé')}
              </button>
              <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => run(onRemove)}>
                {t('Retirer')}
              </button>
            </>
          )}
        </div>
      )}
    </form>
  );
}

const BADGE_TONE = { good: 'border-good/50 text-good-ink', warning: 'border-warning/50 text-warning', muted: 'border-rule text-muted' };
function Badge({ tone, children }: { tone: keyof typeof BADGE_TONE; children: ReactNode }) {
  return <span className={`rounded-full border px-2 py-0.5 text-2xs ${BADGE_TONE[tone]}`}>{children}</span>;
}
