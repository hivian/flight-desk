import { useState } from 'react';
import { RULE_LENGTH, type TradingRule } from '../../../shared/schemas.ts';
import { DAY_MONTH, formatCount } from '../format.ts';
import { LoadState } from '../ui.tsx';
import { useRules } from '../use-rules.ts';
import { t } from '../../../shared/i18n.ts';

// How an adopted rule holds up: the verdicts since its adoption, and how many found it broken.
function record(rule: TradingRule) {
  const since = rule.decidedAt === null ? '' : t(' depuis le {day}', { day: DAY_MONTH.format(rule.decidedAt) });
  if (rule.judged === 0) return t('Aucun trade jugé{since}.', { since });
  const kept = rule.judged - rule.broken;
  return t('Tenue sur {kept} des {judged} trades jugés{since}.', { kept: formatCount(kept), judged: formatCount(rule.judged), since });
}

// The rules of process, under the risk limits: Hermes proposes them, the trader adopts them; the ticket recalls them and
// each verdict checks them.
export function ProcessRules() {
  const { rules, error, add, decide } = useRules();
  const [text, setText] = useState('');
  if (!rules) return <LoadState error={error} waiting={t('Chargement des règles…')} />;
  const proposed = rules.filter((r) => r.status === 'proposed');
  const adopted = rules.filter((r) => r.status === 'adopted');
  const closed = rules.filter((r) => r.status === 'rejected' || r.status === 'retired');
  const act = (request: Promise<void>) => void request.catch(() => undefined);

  return (
    <section className="grid gap-6 border-t border-rule pt-6">
      <div>
        <h2 className="text-base font-bold text-ink">{t('Règles de process')}</h2>
        <p className="mt-1 max-w-prose text-2xs text-muted">
          {t('Hermes en propose quand il voit une erreur revenir dans tes trades ; tu les adoptes ou non. Les règles adoptées s’affichent dans le ticket et Hermes vérifie à chaque verdict si le trade les a tenues.')}
        </p>
      </div>

        {proposed.length > 0 && (
          <section className="grid gap-3">
            <h3 className="font-bold text-ink">{t('Proposées par Hermes')}</h3>
            <ul className="grid gap-4">
              {proposed.map((rule) => (
                <li key={rule.id} className="grid gap-2 border-l-2 border-rule-strong pl-4">
                  <p className="text-ink">{rule.text}</p>
                  {rule.reason && <p className="max-w-prose text-2xs text-ink-2">{rule.reason}</p>}
                  <div className="flex gap-2">
                    <button type="button" onClick={() => act(decide(rule.id, 'adopted'))} className="btn btn-primary">
                      {t('Adopter')}
                    </button>
                    <button type="button" onClick={() => act(decide(rule.id, 'rejected'))} className="btn btn-secondary">
                      {t('Refuser')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="grid gap-3">
          <h3 className="font-bold text-ink">{t('Adoptées')}</h3>
          {adopted.length === 0 ? (
            <p className="text-ink-2">{t('Aucune règle adoptée. Écris la tienne ci-dessous, ou attends les propositions de Hermes.')}</p>
          ) : (
            <ul className="grid divide-y divide-rule border-y border-rule">
              {adopted.map((rule) => (
                <li key={rule.id} className="flex items-baseline justify-between gap-4 py-3">
                  <div className="grid min-w-0 gap-0.5">
                    <p className="text-ink">{rule.text}</p>
                    <p className="text-2xs text-muted">
                      {rule.author === 'hermes' ? t('Proposée par Hermes') : t('Écrite par toi')}. {record(rule)}
                    </p>
                  </div>
                  <button type="button" onClick={() => act(decide(rule.id, 'retired'))} className="btn btn-secondary">
                    {t('Retirer')}
</button>
                </li>
              ))}
            </ul>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void add(text.trim()).then(() => setText(''), () => undefined);
            }}
            className="flex gap-2"
          >
            <input
              aria-label={t('Nouvelle règle')}
              value={text}
              maxLength={RULE_LENGTH.max}
              onChange={(event) => setText(event.target.value)}
              placeholder={t('Stop posé avant d’envoyer, jamais après')}
              className="min-w-0 flex-1 field"
            />
            <button type="submit" disabled={text.trim().length < RULE_LENGTH.min} className="btn btn-primary">
              {t('Ajouter')}
</button>
          </form>
          {error && <p className="text-2xs text-critical-ink">{error}</p>}
        </section>

        {closed.length > 0 && (
          <section className="grid gap-2">
            <h3 className="font-bold text-ink-2">{t('Retirées et refusées')}</h3>
            <ul className="grid gap-1 text-2xs text-muted">
              {closed.map((rule) => (
                <li key={rule.id}>
                  {rule.text} <span>({rule.status === 'retired' ? t('retirée, {record}', { record: record(rule).toLowerCase() }) : t('refusée')})</span>
                </li>
              ))}
            </ul>
          </section>
        )}
    </section>
  );
}
