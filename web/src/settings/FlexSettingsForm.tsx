import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import type { FlexStatus } from '../../../shared/schemas.ts';
import { postJson, putJson } from '../api.ts';
import { DATE_TIME, DAY_MONTH_YEAR } from '../format.ts';
import { useEngineData } from '../use-engine.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

// The query's three sections, by the names the Client Portal gives them and their fields, and what the desk takes from each.
const SECTIONS = translated([
  { name: 'Net Asset Value (NAV) Summary in Base', use: msg('La valeur du compte chaque jour'), fields: 'Report Date, Total' },
  { name: 'Cash Transactions', use: msg('Dépôts, retraits, intérêts et dividendes'), fields: 'Type, Amount, FX Rate to Base, Date/Time, Report Date' },
  {
    name: 'Trades',
    use: msg('Les trades passés sans le poste'),
    fields: 'Symbol, Currency, FX Rate to Base, Asset Class, Buy/Sell, Quantity, Trade Price, Proceeds, IB Commission, IB Commission Currency, Date/Time, IB Order ID, IB Execution ID, Order Reference, Level of Detail',
  },
]);

// The Flex query that gives the account's value day by day: its id and the service's token, entered here once.
export function FlexSettingsForm() {
  const { data: status, error, set, fail } = useEngineData<FlexStatus>(API.flexSettings);
  // The id as typed; null shows the stored one.
  const [typedId, setTypedId] = useState<string | null>(null);
  const queryId = typedId ?? status?.queryId ?? '';
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  const run = (request: Promise<FlexStatus>) => {
    setBusy(true);
    request
      .then((next) => {
        set(next);
        setToken('');
      }, fail)
      .finally(() => setBusy(false));
  };

  return (
    <form
      className="grid grid-cols-1 content-start gap-3 rounded-control border border-rule p-4"
      onSubmit={(event) => {
        event.preventDefault();
        run(putJson<FlexStatus>(API.flexSettings, { queryId: queryId.trim(), ...(token.trim() && { token: token.trim() }) }));
      }}
    >
      <div>
        <h3 className="font-bold text-ink">{t('Historique du compte (IBKR Flex)')}</h3>
        <p className="mt-1 max-w-prose text-2xs text-muted">{t('La valeur du compte jour par jour, pour le rendement réel et le Sharpe de Performance. Relevée chaque matin.')}</p>
      </div>
      <FlexHelp open={status?.configured === false} />
      <div className="flex flex-wrap gap-3">
        <label className="grid gap-1">
          <span className="text-2xs text-ink-2">{t('Identifiant de la requête')}</span>
          <input value={queryId} inputMode="numeric" onChange={(event) => setTypedId(event.target.value)} placeholder="123456" className="field w-40" />
        </label>
        <label className="grid w-80 max-w-full gap-1">
          <span className="text-2xs text-ink-2">{t('Jeton du Flex Web Service')}</span>
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={status?.configured ? t('Enregistré, laisse vide pour le garder') : t('Généré dans le Client Portal')}
            className="field w-full"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-baseline gap-3">
        <button type="submit" disabled={busy} className="btn btn-primary">
          {t('Enregistrer et relever')}
        </button>
        <button type="button" disabled={busy || !status?.configured} onClick={() => run(postJson<FlexStatus>(API.flexSync, {}))} className="btn btn-secondary">
          {t('Relever maintenant')}
        </button>
        <button
          type="button"
          disabled={busy || !status?.configured}
          onClick={() => run(postJson<FlexStatus>(API.flexBackfill, {}))}
          title={t('Un rapport par an, 365 jours au plus chacun, jusqu’à l’ouverture du compte')}
          className="btn btn-secondary"
        >
          {t('Récupérer les années d’avant')}
        </button>
        {busy ? (
          <span className="text-2xs text-muted">{t('Relevé en cours, IBKR prépare le rapport (une minute par année d’historique)…')}</span>
        ) : (
          status?.lastSync && (
            <span className="text-2xs text-ink-2">
              {t('Dernier relevé le {when}.', { when: DATE_TIME.format(status.lastSync) })}{status.since && ` ${t('Historique depuis le {day}.', { day: DAY_MONTH_YEAR.format(Date.parse(status.since)) })}`}
            </span>
          )
        )}
      </div>
      {(error ?? status?.error) && <p className="text-2xs text-critical-ink">{error ?? status?.error}</p>}
    </form>
  );
}

// How to create the query and its token at IBKR: open until a query is set, folded away after.
function FlexHelp({ open }: { open: boolean }) {
  return (
    <details open={open} className="text-2xs text-ink-2">
      <summary className="w-fit cursor-pointer text-sm text-set max-desk:py-3">{t('Comment faire')}</summary>
      <ol className="mt-2 grid max-w-prose list-decimal gap-2 pl-5">
        <li>{t('Dans le Client Portal d’IBKR, ouvre Performance & Reports, Flex Queries, puis le + à côté d’Activity Flex Query. Donne un nom à la requête.')}</li>
        <li>
          {t('Ajoute ces trois sections. Dans chacune, coche Select All puis Save.')}
          <dl className="mt-2 grid gap-2">
            {SECTIONS.map(({ name, use, fields }) => (
              <div key={name}>
                <dt className="font-bold text-ink">{name}</dt>
                <dd>{use}</dd>
                <dd className="text-muted">{t('Champs lus : {fields}', { fields })}</dd>
              </div>
            ))}
          </dl>
        </li>
        <li>{t('Règle le reste ainsi : Format XML, Period Last 365 Calendar Days, Date Format yyyyMMdd, Time Format HHmmss, Date/Time Separator semi-colon (;). Puis Continue et Create.')}</li>
        <li>{t('Note l’identifiant de la requête : il est à côté de son nom, sous l’icône d’information.')}</li>
        <li>{t('Sur la même page, ouvre Flex Web Service Configuration, active le service et génère un jeton. Choisis la durée la plus longue, un an, et laisse l’adresse IP vide.')}</li>
        <li>{t('Colle les deux ci-dessous. Ensuite, seul le jeton est à refaire, une fois par an.')}</li>
      </ol>
    </details>
  );
}
