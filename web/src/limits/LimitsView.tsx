import { useState } from 'react';
import { LIMIT_COPY } from '../../../shared/copy.ts';
import { DAY_LOCK, FLOOR_LIMITS, LIMIT_KINDS, type ListingCurrency, type LimitChangeKind, type LimitChangeRecord, type LimitConfig } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { DATE_TIME, LIMIT_FORMAT, parseDecimal } from '../format.ts';
import { ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { ObservationPanel } from './ObservationPanel.tsx';
import { ProcessRules } from './ProcessRules.tsx';
import { JournalTagsEditor } from './JournalTagsEditor.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';

const LIMIT_HELP: Record<LimitChangeKind, string> = translated({
  TRADE_RISK_PCT: msg("Ce qu'un trade peut perdre si son stop est touché, en % du capital."),
  POSITION_PCT: msg("Taille d'une seule position, en % du capital."),
  DAY_LOSS_PCT: msg('Perte du jour depuis minuit, heure du poste, plus ce que ce trade peut perdre, en % du capital.'),
  TRADES_PER_DAY: msg("Ordres envoyés aujourd'hui, celui-ci compris."),
  MARGIN_CUSHION_PCT: msg("Réserve de marge minimale pour ouvrir un trade, mesurée avant l'ordre."),
  DAY_LOCK: msg("Bloquer les nouveaux ordres d'entrée quand la perte du jour ou le nombre de trades du jour est atteint, jusqu'à minuit, heure du poste. Sorties, stops et annulations restent permis ; le mois d'observation le suspend."),
});
// The limits, then the day's lock: off until the trader turns it on.
const ROWS: readonly LimitChangeKind[] = [...LIMIT_KINDS, DAY_LOCK];
const valueOf = (config: LimitConfig, kind: LimitChangeKind) => (kind === DAY_LOCK ? Number(config.dayLock ?? false) : config.limits[kind]);

const shown = (kind: LimitChangeKind, value: number) => (FLOOR_LIMITS.has(kind) ? t('min {value}', { value: LIMIT_FORMAT[kind](value) }) : LIMIT_FORMAT[kind](value));

// next: the value it takes with no figure typed, the lock turned the other way.
function LimitEditor({ kind, next, onSaved, onClose }: { kind: LimitChangeKind; next?: number; onSaved: (config: LimitConfig) => void; onClose: () => void }) {
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = () => {
    const parsed = next ?? parseDecimal(value);
    if (parsed === null) return setError(t('Valeur invalide.'));
    setBusy(true);
    // The engine answers with the limits now in force.
    putJson<LimitConfig>(API.limits, { kind, value: parsed, reason })
      .then(onSaved, (failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="mt-2 grid gap-2">
      {next === undefined && (
        <label className="grid gap-1">
          <span className="text-2xs text-ink-2">{t('Nouvelle valeur')}</span>
          <input
            inputMode="decimal"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            className="w-32 field px-2 py-1 text-right tabular-nums"
          />
        </label>
      )}
      <label className="grid gap-1">
        <span className="text-2xs text-ink-2">{t('Pourquoi tu la changes')}</span>
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} className="field resize-none py-2" />
      </label>
      {error && <p className="text-2xs text-critical-ink">{error}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={save} className="btn btn-primary">
          {t('Enregistrer')}
        </button>
        <button type="button" onClick={onClose} className="btn btn-secondary">
          {t('Annuler')}
        </button>
      </div>
    </div>
  );
}

export function LimitsView({ config, onChanged, currency }: { config: LimitConfig; onChanged: (config: LimitConfig) => void; currency: ListingCurrency }) {
  const [editing, setEditing] = useState<LimitChangeKind | null>(null);
  // Each limit changed: the observation's report read again, the change among its own.
  const [changes, setChanges] = useState(0);
  const { data: history, error: historyError, set: setHistory, fail: historyFailed } = useEngineData<LimitChangeRecord[]>(API.limitChanges);
  const loadHistory = () => getJson<LimitChangeRecord[]>(API.limitChanges).then(setHistory, historyFailed);

  return (
    <div className="min-h-0 overflow-auto px-4 py-6 desk:px-8">
      <div className="mx-auto grid max-w-4xl gap-6">
        <ViewHeader title={t('Règles')}>
          {t('Les limites de risque contrôlent chaque ordre, les règles de process cadrent ta façon de trader.')}
        </ViewHeader>
        <ObservationPanel key={changes} currency={currency} />
        <section>
          <h2 className="text-base font-bold text-ink">{t('Limites de risque')}</h2>
                      <p className="mt-1 mb-3 max-w-prose text-2xs text-muted">{t('Chaque ordre est contrôlé avec ces seuils : un dépassement avertit et reste noté avec l’ordre ; seul le verrou du jour, activé, bloque. Un changement demande un motif et reste inscrit au journal.')}</p>
          <ul className="grid divide-y divide-rule border-y border-rule">
            {ROWS.map((kind) => (
              <li key={kind} className="py-3">
                <div className="flex items-baseline justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-ink">{LIMIT_COPY[kind]}</p>
                    <p className="text-2xs text-muted">{LIMIT_HELP[kind]}</p>
                  </div>
                  <div className="flex shrink-0 items-baseline gap-3">
                    <span className="tabular-nums text-ink">{shown(kind, valueOf(config, kind))}</span>
                    {editing !== kind && (
                      <button type="button" onClick={() => setEditing(kind)} className="btn btn-secondary text-2xs">
                        {kind !== DAY_LOCK ? t('Modifier') : config.dayLock ? t('Désactiver') : t('Activer')}
                      </button>
                    )}
                  </div>
                </div>
                {editing === kind && (
                  <LimitEditor
                    kind={kind}
                    {...(kind === DAY_LOCK ? { next: config.dayLock ? 0 : 1 } : {})}
                    onClose={() => setEditing(null)}
                    onSaved={(next) => {
                      onChanged(next);
                      setEditing(null);
                      setChanges((n) => n + 1);
                      void loadHistory();
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2 className="font-bold text-ink">{t('Changements')}</h2>
          {historyError ? (
            <p role="alert" className="mt-1 text-2xs text-critical-ink">
              Journal non chargé : {historyError}
            </p>
          ) : !history ? (
            <p className="mt-1 text-2xs text-muted">{t('Chargement du journal…')}</p>
          ) : history.length === 0 ? (
            <p className="mt-1 text-2xs text-muted">{t('Aucun changement : les seuils sont ceux du moteur.')}</p>
          ) : (
            <table className="mt-2 w-full border-collapse text-2xs">
              <thead className="text-muted">
                <tr className="border-b border-rule">
                  <th className="w-px whitespace-nowrap py-1.5 pr-3 text-left font-normal">{t('Date')}</th>
                                      <th className="w-px whitespace-nowrap py-1.5 pr-3 text-left font-normal">{t('Limite')}</th>
                                      <th className="w-px whitespace-nowrap py-1.5 pr-3 text-right font-normal">{t('Nouvelle valeur')}</th>
                                      <th className="py-1.5 text-left font-normal">{t('Motif')}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((change) => (
                  <tr key={`${change.at}-${change.kind}`} className="border-b border-rule align-baseline">
                    <td className="whitespace-nowrap py-1.5 pr-3 tabular-nums text-ink-2">{DATE_TIME.format(change.at)}</td>
                    <td className="whitespace-nowrap py-1.5 pr-3">{LIMIT_COPY[change.kind]}</td>
                    <td className="whitespace-nowrap py-1.5 pr-3 text-right tabular-nums">{shown(change.kind, change.value)}</td>
                    <td className="py-1.5 text-ink-2">{change.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <ProcessRules />
        <JournalTagsEditor />
      </div>
    </div>
  );
}
