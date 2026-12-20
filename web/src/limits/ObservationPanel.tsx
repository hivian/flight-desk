import { useState, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { LIMIT_COPY } from '../../../shared/copy.ts';
import { DAY_LOCK, OBSERVATION_DAYS, type ListingCurrency, type ObservationReport, type ObservationState } from '../../../shared/schemas.ts';
import { WEEK_DAYS } from '../../../shared/time.ts';
import { deleteJson, postJson } from '../api.ts';
import { NO_VALUE, DAY_MONTH, formatCount, formatPct, formatR, LIMIT_FORMAT } from '../format.ts';
import { Money } from '../Money.tsx';
import { useEngineData } from '../use-engine.ts';
import { t } from '../../../shared/i18n.ts';

// Two weeks, a month, two months.
const DURATIONS = [2 * WEEK_DAYS, OBSERVATION_DAYS.default, 2 * OBSERVATION_DAYS.default];

function Figure({ label, value, detail }: { label: string; value: ReactNode; detail?: string }) {
  return (
    <div className="grid content-start gap-0.5">
      <span className="text-2xs text-muted">{label}</span>
      <span className="tabular-nums text-ink">{value}</span>
      {detail && <span className="text-2xs text-ink-2">{detail}</span>}
    </div>
  );
}

function Report({ report, currency }: { report: ObservationReport; currency: ListingCurrency }) {
  const { trades } = report;
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-4 desk:grid-cols-4">
        <Figure label={t('Ordres envoyés')} value={formatCount(report.orders)} detail={t("{count} au-delà d'une limite", { count: report.ordersBreaching })} />
        <Figure
          label={t('Risque par trade')}
          value={report.riskPerTrade.average === null ? NO_VALUE : formatPct(report.riskPerTrade.average, 2)}
          detail={report.riskPerTrade.max === null ? undefined : t('au plus {pct}', { pct: formatPct(report.riskPerTrade.max, 2) })}
        />
        <Figure label={t('Journée la plus chargée')} value={t('{count} ordre', { count: report.busiestDay })} />
        <Figure label={t('Stops déplacés')} value={formatCount(report.stopMoves)} detail={t('{count} annulés', { count: report.stopCancels })} />
        <Figure
          label={t('Trades clôturés')}
          value={formatCount(trades.closed)}
          detail={`${t('{count} gagnant', { count: trades.wins })}, ${t('{count} perdant', { count: trades.losses })}`}
        />
        <Figure label={t('Résultat')} value={trades.closed ? <Money value={trades.pnl} currency={currency} signed /> : NO_VALUE} />
        <Figure
          label={t('R moyen')}
          value={trades.averageR === null ? NO_VALUE : formatR(trades.averageR, true)}
          detail={trades.worstR === null ? undefined : t('pire {r}', { r: formatR(trades.worstR, true) })}
        />
        <Figure label={t('Sans décision')} value={formatCount(report.undecided)} />
        <Figure label={t('Limites modifiées')} value={formatCount(report.limitChanges.length)} />
      </div>
      {report.breaches.length > 0 && (
        <ul className="grid gap-1 border-t border-rule pt-3">
          {report.breaches.map((breach) => (
            <li key={breach.kind} className="flex items-baseline justify-between gap-4">
              <span className="text-ink-2">{LIMIT_COPY[breach.kind]}</span>
              <span className="text-2xs tabular-nums text-ink-2">
                {formatCount(breach.orders)} ordres, jusqu'à {LIMIT_FORMAT[breach.kind](breach.worst)}
                <span className="text-muted"> pour {LIMIT_FORMAT[breach.kind](breach.limit)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {report.limitChanges.length > 0 && (
        <ul className="grid gap-1 border-t border-rule pt-3">
          {report.limitChanges.map((change) => (
            <li key={change.at} className="flex items-baseline justify-between gap-4">
              <span className="text-ink-2">
                {LIMIT_COPY[change.kind]} {change.kind === DAY_LOCK ? '' : 'à '}{LIMIT_FORMAT[change.kind](change.value)}
                <span className="text-muted"> le {DAY_MONTH.format(change.at)}</span>
              </span>
              <span className="truncate text-2xs text-muted" title={change.reason}>
                {change.reason}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The month of observation, at the head of the limits: started by the trader, it lets every order past the limits and
// notes each breach; at its end Hermes is asked for an assessment and the rules it would set.
export function ObservationPanel({ currency }: { currency: ListingCurrency }) {
  const { data: state, error, set, fail } = useEngineData<ObservationState>(API.observation);
  const [days, setDays] = useState<number>(OBSERVATION_DAYS.default);
  const [busy, setBusy] = useState(false);
  const run = (request: () => Promise<ObservationState>) => {
    setBusy(true);
    request()
      .then(set, fail)
      .finally(() => setBusy(false));
  };
  if (!state) return error ? <p className="text-2xs text-critical-ink">{error}</p> : null;

  const { active, last, report } = state;
  return (
    <section className="grid gap-4 rounded-window border border-rule bg-panel p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-bold text-ink">
            {active && report ? t("Mois d'observation, jour {day} sur {days}", { day: report.day, days: report.days }) : t("Mois d'observation")}
          </h2>
          <p className="mt-1 max-w-prose text-2xs text-ink-2">
            {active
              ? t("Jusqu'au {until}, aucune limite ne bloque d'ordre : chaque dépassement est noté avec sa décision.", { until: DAY_MONTH.format(active.until) })
              : last
                ? t("Observation du {since} au {until}. Hermes reçoit la demande de bilan par la route « Bilan d'observation » (Réglages) et l'écrit dans son journal, avec les limites et les règles qu'il fixerait.", { since: DAY_MONTH.format(last.since), until: DAY_MONTH.format(last.until) })
                : t("Un temps où les limites ne bloquent rien : chaque ordre est mesuré et noté. À la fin, Hermes en tire un bilan psychologique et technique, et les limites et règles qu'il fixerait.")}
          </p>
        </div>
        {active ? (
          <button type="button" disabled={busy} onClick={() => run(() => deleteJson<ObservationState>(API.observation))} className="btn btn-secondary">
            {t("Arrêter l'observation")}
</button>
        ) : (
          <div className="flex items-center gap-2">
            <select value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label={t('Durée')} className="field py-1">
              {DURATIONS.map((d) => (
                <option key={d} value={d}>
                  {t('{days} jours', { days: d })}
                </option>
              ))}
            </select>
            <button type="button" disabled={busy} onClick={() => run(() => postJson<ObservationState>(API.observation, { days }))} className="btn btn-primary">
              {t('Démarrer')}
</button>
          </div>
        )}
      </div>
      {report && <Report report={report} currency={currency} />}
      {error && <p className="text-2xs text-critical-ink">{error}</p>}
    </section>
  );
}
