import { useState, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { LIMIT_COPY } from '../../../shared/copy.ts';
import { DAY_LOCK, OBSERVATION_DAYS, type ListingCurrency, type ObservationReport, type ObservationState } from '../../../shared/schemas.ts';
import { WEEK_DAYS } from '../../../shared/time.ts';
import { deleteJson, postJson } from '../api.ts';
import { NO_VALUE, DAY_MONTH, formatCount, formatPct, formatR, LIMIT_FORMAT } from '../format.ts';
import { Money } from '../Money.tsx';
import { Block } from '../analysis/performance-pieces.tsx';
import type { useEngineData } from '../use-engine.ts';
import { t } from '../../../shared/i18n.ts';

// Two weeks, a month, two months.
const DURATIONS = [2 * WEEK_DAYS, OBSERVATION_DAYS.default, 2 * OBSERVATION_DAYS.default];

function Figure({ label, value, detail }: { label: string; value: ReactNode; detail?: string }) {
  return (
    <div className="grid content-start gap-0.5">
      <span className="text-2xs text-ink-2">{label}</span>
      <span>
        <span className="tabular-nums text-ink">{value}</span>
        {detail && <span className="text-2xs text-ink-2"> · {detail}</span>}
      </span>
    </div>
  );
}

function Report({ report, currency }: { report: ObservationReport; currency: ListingCurrency }) {
  const { trades } = report;
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-x-6 gap-y-3 desk:grid-cols-3">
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
                {t('{count} ordre, jusqu’à {worst}', { count: breach.orders, worst: LIMIT_FORMAT[breach.kind](breach.worst) })}
                <span className="text-muted"> {t('pour {limit}', { limit: LIMIT_FORMAT[breach.kind](breach.limit) })}</span>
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

type Observation = ReturnType<typeof useEngineData<ObservationState>>;

// A start or a stop sent to the engine, which answers with the observation as it now stands.
function useRun({ set, fail }: Observation) {
  const [busy, setBusy] = useState(false);
  const run = (request: () => Promise<ObservationState>) => {
    setBusy(true);
    request()
      .then(set, fail)
      .finally(() => setBusy(false));
  };
  return { busy, run };
}

// At the head of the Rules while an observation runs: it changes what the limits do, nothing blocks until its end.
export function ObservationBanner({ observation }: { observation: Observation }) {
  const { busy, run } = useRun(observation);
  const active = observation.data?.active;
  if (!active) return null;
  const report = observation.data?.report;
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-control border-l-2 border-warning bg-panel py-2 pr-2 pl-3">
      <p className="min-w-0 text-ink-2">
        <span className="font-bold text-ink">{report ? t("Mois d'observation, jour {day} sur {days}", { day: report.day, days: report.days }) : t("Mois d'observation")}</span>
        {' · '}
        {t("Jusqu'au {until}, aucune limite ne bloque d'ordre.", { until: DAY_MONTH.format(active.until) })}
      </p>
      <button type="button" disabled={busy} onClick={() => run(() => deleteJson<ObservationState>(API.observation))} className="btn btn-secondary btn-sm">
        {t("Arrêter l'observation")}
      </button>
    </div>
  );
}

// The month of observation, under the rules: started by the trader, it lets every order past the limits and notes each
// breach; at its end Hermes is asked for an assessment and the rules it would set.
export function ObservationSection({ observation, currency }: { observation: Observation; currency: ListingCurrency }) {
  const { data: state, error } = observation;
  const [days, setDays] = useState<number>(OBSERVATION_DAYS.default);
  const { busy, run } = useRun(observation);
  const active = state?.active;
  const report = state?.report;
  const last = state?.last;
  const start = state && !active && (
    <div className="flex items-center gap-2">
      <select value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label={t('Durée')} className="field py-0.5 text-2xs">
        {DURATIONS.map((d) => (
          <option key={d} value={d}>
            {t('{days} jours', { days: d })}
          </option>
        ))}
      </select>
      <button type="button" disabled={busy} onClick={() => run(() => postJson<ObservationState>(API.observation, { days }))} className="btn btn-secondary btn-sm">
        {t('Démarrer')}
      </button>
    </div>
  );
  return (
    <Block
      id="rules-observation"
      title={active && report ? t("Mois d'observation, jour {day} sur {days}", { day: report.day, days: report.days }) : t("Mois d'observation")}
      lead={
        !active && last
          ? t("Observation du {since} au {until}. Hermes reçoit la demande de bilan par la route « Bilan d'observation » (Réglages) et l'écrit dans son journal, avec les limites et les règles qu'il fixerait.", { since: DAY_MONTH.format(last.since), until: DAY_MONTH.format(last.until) })
          : t("Un temps où les limites ne bloquent rien : chaque ordre est mesuré et noté. À la fin, Hermes en tire un bilan psychologique et technique, et les limites et règles qu'il fixerait.")
      }
      controls={start || undefined}
    >
      {report && <Report report={report} currency={currency} />}
      {error && <p className="text-2xs text-critical-ink">{error}</p>}
    </Block>
  );
}
