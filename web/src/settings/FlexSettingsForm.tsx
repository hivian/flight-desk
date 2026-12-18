import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import { FLEX_SYNC_HOURS, type FlexStatus } from '../../../shared/schemas.ts';
import { postJson, putJson } from '../api.ts';
import { DATE_TIME, DAY_MONTH_YEAR } from '../format.ts';
import { useEngineData } from '../use-engine.ts';
import { t } from '../../../shared/i18n.ts';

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
      className="grid content-start gap-3 rounded-control border border-rule p-4"
      onSubmit={(event) => {
        event.preventDefault();
        run(putJson<FlexStatus>(API.flexSettings, { queryId: queryId.trim(), ...(token.trim() && { token: token.trim() }) }));
      }}
    >
      <div>
        <h3 className="font-bold text-ink">{t('Historique du compte (IBKR Flex)')}</h3>
        <p className="mt-1 max-w-prose text-2xs text-muted">
          {t('La valeur du compte jour par jour, pour le rendement réel et le Sharpe de la vue Performance. Dans le Client Portal : Performance et rapports, Flex Queries, crée une requête d’activité avec les sections Equity Summary in Base, Cash Transactions et Trades (niveau Execution, pour les trades d’avant le poste), sur les 365 derniers jours, dates au format yyyyMMdd, heures HHmmss séparées par « ; ». Puis active le Flex Web Service et génère son jeton. Le moteur relit le rapport toutes les {hours} heures.', { hours: FLEX_SYNC_HOURS })}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="grid gap-1">
          <span className="text-2xs text-ink-2">{t('Identifiant de la requête')}</span>
          <input value={queryId} inputMode="numeric" onChange={(event) => setTypedId(event.target.value)} placeholder="123456" className="field w-40" />
        </label>
        <label className="grid gap-1">
          <span className="text-2xs text-ink-2">{t('Jeton du Flex Web Service')}</span>
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={status?.configured ? t('Enregistré, laisse vide pour le garder') : t('Généré dans le Client Portal')}
            className="field w-80"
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
