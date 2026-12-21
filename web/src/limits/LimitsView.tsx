import { useRef, useState } from 'react';
import { LIMIT_COPY } from '../../../shared/copy.ts';
import { DAY_LOCK, FLOOR_LIMITS, type LimitKind, type ListingCurrency, type LimitChangeKind, type LimitChangeRecord, type LimitConfig, type ObservationState } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { DATE_TIME, LIMIT_FORMAT, parseDecimal } from '../format.ts';
import { ViewHeader } from '../ui.tsx';
import { Block } from '../analysis/performance-pieces.tsx';
import { AnchorNav } from '../shell/anchor-nav.tsx';
import { useEngineData } from '../use-engine.ts';
import { ObservationBanner, ObservationSection } from './ObservationPanel.tsx';
import { ProcessRules } from './ProcessRules.tsx';
import { JournalTagsEditor } from './JournalTagsEditor.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';

const LIMIT_HELP: Record<LimitKind, string> = translated({
  TRADE_RISK_PCT: msg("Ce qu'un trade peut perdre si son stop est touché, en % du capital."),
  POSITION_PCT: msg("Taille d'une seule position, en % du capital."),
  DAY_LOSS_PCT: msg('Perte du jour depuis minuit, heure du poste, plus ce que ce trade peut perdre, en % du capital.'),
  TRADES_PER_DAY: msg("Ordres envoyés aujourd'hui, celui-ci compris."),
  MARGIN_CUSHION_PCT: msg("Réserve de marge minimale pour ouvrir un trade, mesurée avant l'ordre."),
});
// The day's lock as it stands: what it does to the day's two limits above it.
const LOCK_HELP = translated({
  off: msg("Ces deux limites avertissent sans bloquer. Activé, il bloque les nouveaux ordres d'entrée dès que l'une est atteinte, jusqu'à minuit, heure du poste."),
  on: msg("Dès que l'une de ces deux limites est atteinte, il bloque les nouveaux ordres d'entrée jusqu'à minuit, heure du poste ; sorties, stops et annulations restent permis. Le mois d'observation le suspend."),
});
// The limits by what they measure: the order alone, the day so far, the account. The day's lock acts on the day's.
const GROUPS: readonly { title: string; kinds: readonly LimitKind[]; lock?: true }[] = [
  { title: msg('Par trade'), kinds: ['TRADE_RISK_PCT', 'POSITION_PCT'] },
  { title: msg('Par jour'), kinds: ['DAY_LOSS_PCT', 'TRADES_PER_DAY'], lock: true },
  { title: msg('Compte'), kinds: ['MARGIN_CUSHION_PCT'] },
];
// What acts on the next order first, then the habits, and the records last.
const ANCHORS = translated([
  { id: 'rules-limits', label: msg('Limites de risque') },
  { id: 'rules-process', label: msg('Règles de process') },
  { id: 'rules-tags', label: msg('Setups et erreurs') },
  { id: 'rules-observation', label: msg("Mois d'observation") },
  { id: 'rules-history', label: msg('Historique') },
]);
// A limit's row: its words, its value in a column aligned down the page, its button. On a phone, value and button go
// under the words.
const ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 desk:grid-cols-[minmax(0,1fr)_6rem_5.5rem]';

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
    <div className="col-span-full mt-2 grid gap-2">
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
  const scroller = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<LimitChangeKind | null>(null);
  const { data: history, error: historyError, set: setHistory, fail: historyFailed } = useEngineData<LimitChangeRecord[]>(API.limitChanges);
  const observation = useEngineData<ObservationState>(API.observation);

  const row = (kind: LimitChangeKind) => (
    <div className={ROW}>
      <div className="min-w-0 max-desk:col-span-2">
        <p className="text-ink">{LIMIT_COPY[kind]}</p>
        <p className="text-2xs text-ink-2">{kind === DAY_LOCK ? (config.dayLock ? LOCK_HELP.on : LOCK_HELP.off) : LIMIT_HELP[kind]}</p>
      </div>
      <span className="tabular-nums text-ink desk:text-right">{shown(kind, valueOf(config, kind))}</span>
      {editing !== kind ? (
        <button type="button" onClick={() => setEditing(kind)} className="btn btn-secondary btn-sm justify-self-end desk:justify-self-stretch">
          {kind !== DAY_LOCK ? t('Modifier') : config.dayLock ? t('Désactiver') : t('Activer')}
        </button>
      ) : (
        <LimitEditor
          kind={kind}
          {...(kind === DAY_LOCK ? { next: config.dayLock ? 0 : 1 } : {})}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            onChanged(next);
            setEditing(null);
            // The change in the journal, and among the observation's own.
            void getJson<LimitChangeRecord[]>(API.limitChanges).then(setHistory, historyFailed);
            void getJson<ObservationState>(API.observation).then(observation.set, observation.fail);
          }}
        />
      )}
    </div>
  );

  return (
    <div ref={scroller} className="relative min-h-0 overflow-auto px-4 pb-6 desk:px-8">
      <div className="mx-auto grid max-w-4xl pt-5">
        <ViewHeader title={t('Règles')}>
          {t('Les limites de risque contrôlent chaque ordre, les règles de process cadrent ta façon de trader.')}
        </ViewHeader>
        <AnchorNav anchors={ANCHORS} scroller={scroller} />
        <ObservationBanner observation={observation} />
        <div className="grid divide-y divide-rule-strong">
          <Block id="rules-limits" title={t('Limites de risque')} lead={t('Chaque ordre est contrôlé avec ces seuils : un dépassement avertit et reste noté, seul le verrou du jour bloque. Un changement demande un motif.')}>
            {GROUPS.map((group) => (
              <section key={group.title} className="grid gap-2">
                <h3 className="font-bold text-ink">{t(group.title)}</h3>
                <ul className="grid divide-y divide-rule border-y border-rule">
                  {group.kinds.map((kind) => (
                    <li key={kind} className="py-3">
                      {row(kind)}
                    </li>
                  ))}
                </ul>
                {/* The group's switch, not a limit of its own: set apart, its value still in the column. */}
                {group.lock && <div className="-mx-3 rounded-control bg-panel px-3 py-3">{row(DAY_LOCK)}</div>}
              </section>
            ))}
          </Block>
          <ProcessRules />
          <JournalTagsEditor />
          <ObservationSection observation={observation} currency={currency} />
          {/* A record, not a control: folded until wanted. */}
          <section aria-labelledby="rules-history" className="scroll-mt-12 py-8">
            <details className="group">
              <summary className="grid cursor-pointer list-none gap-0.5 [&::-webkit-details-marker]:hidden">
                <span className="flex items-baseline gap-2">
                  <span aria-hidden="true" className="inline-block text-ink-2 transition-transform group-open:rotate-90">
                    ▸
                  </span>
                  <h2 id="rules-history" className="text-base font-bold text-ink">
                    {history ? t('Historique des changements ({count})', { count: history.length }) : t('Historique des changements')}
                  </h2>
                </span>
                <span className="max-w-prose pl-5 text-2xs text-ink-2">{t('Chaque changement de limite ou du verrou, avec sa date et son motif.')}</span>
              </summary>
              {historyError ? (
                <p role="alert" className="mt-3 text-2xs text-critical-ink">
                  {t('Journal non chargé : {error}', { error: historyError })}
                </p>
              ) : !history ? (
                <p className="mt-3 text-2xs text-ink-2">{t('Chargement du journal…')}</p>
              ) : history.length === 0 ? (
                <p className="mt-3 text-2xs text-ink-2">{t('Aucun changement : les seuils sont ceux du moteur.')}</p>
              ) : (
                <table className="mt-3 w-full border-collapse text-2xs">
                  <thead className="text-ink-2">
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
            </details>
          </section>
        </div>
      </div>
    </div>
  );
}
