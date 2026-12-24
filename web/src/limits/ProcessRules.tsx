import { useState } from 'react';
import { RULE_LENGTH, type TradingRule } from '../../../shared/schemas.ts';
import { DAY_MONTH, formatCount } from '../format.ts';
import { LoadState } from '../ui.tsx';
import { Block } from '../analysis/performance-pieces.tsx';
import { useRules } from '../use-rules.ts';
import { t } from '../../../shared/text.ts';

// How an adopted rule holds up: the verdicts since its adoption, and how many found it broken.
function record(rule: TradingRule) {
  const since = rule.decidedAt === null ? '' : t(' since {day}', { day: DAY_MONTH.format(rule.decidedAt) });
  if (rule.judged === 0) return t('No trade judged{since}.', { since });
  const kept = rule.judged - rule.broken;
  return t('Kept on {kept} of the {judged} trades judged{since}.', { kept: formatCount(kept), judged: formatCount(rule.judged), since });
}

// The rules of process, under the risk limits: Hermes proposes them, the trader adopts them; the ticket recalls them and
// each verdict checks them.
export function ProcessRules() {
  const { rules, error, add, decide } = useRules();
  const [text, setText] = useState('');
  if (!rules) return <LoadState error={error} waiting="Loading the rules…" />;
  const proposed = rules.filter((r) => r.status === 'proposed');
  const adopted = rules.filter((r) => r.status === 'adopted');
  const closed = rules.filter((r) => r.status === 'rejected' || r.status === 'retired');
  const act = (request: Promise<void>) => void request.catch(() => undefined);

  return (
    <Block
      id="rules-process"
      title="Process rules"
      lead="Write your own, or adopt those Hermes suggests when a mistake keeps coming back. They show in the order ticket, and Hermes checks whether each trade kept them."
    >

        {proposed.length > 0 && (
          <section className="grid gap-3">
            <h3 className="font-bold text-ink">Proposed by Hermes</h3>
            <ul className="grid gap-4">
              {proposed.map((rule) => (
                <li key={rule.id} className="grid gap-2 border-l-2 border-rule-strong pl-4">
                  <p className="text-ink">{rule.text}</p>
                  {rule.reason && <p className="max-w-prose text-2xs text-ink-2">{rule.reason}</p>}
                  <div className="flex gap-2">
                    <button type="button" onClick={() => act(decide(rule.id, 'adopted'))} className="btn btn-primary">
                      Adopt
                    </button>
                    <button type="button" onClick={() => act(decide(rule.id, 'rejected'))} className="btn btn-secondary">
                      Reject
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="grid gap-3">
          <h3 className="font-bold text-ink">Adopted</h3>
          {adopted.length === 0 ? (
            <p className="text-ink-2">None yet.</p>
          ) : (
            <ul className="grid divide-y divide-rule border-y border-rule">
              {adopted.map((rule) => (
                <li key={rule.id} className="flex items-baseline justify-between gap-4 py-3">
                  <div className="grid min-w-0 gap-0.5">
                    <p className="text-ink">{rule.text}</p>
                    <p className="text-2xs text-ink-2">
                      {rule.author === 'hermes' ? 'Proposed by Hermes' : 'Written by you'}. {record(rule)}
                    </p>
                  </div>
                  <button type="button" onClick={() => act(decide(rule.id, 'retired'))} className="btn btn-secondary btn-sm">
                    Remove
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
              aria-label="New rule"
              value={text}
              maxLength={RULE_LENGTH.max}
              onChange={(event) => setText(event.target.value)}
              placeholder="Stop set before sending, never after"
              className="min-w-0 flex-1 field"
            />
            <button type="submit" disabled={text.trim().length < RULE_LENGTH.min} className="btn btn-primary">
              Add
</button>
          </form>
          {error && <p className="text-2xs text-critical-ink">{error}</p>}
        </section>

        {closed.length > 0 && (
          <section className="grid gap-2">
            <h3 className="font-bold text-ink-2">Retired and rejected</h3>
            <ul className="grid gap-1 text-2xs text-muted">
              {closed.map((rule) => (
                <li key={rule.id}>
                  {rule.text} <span>({rule.status === 'retired' ? t('retired, {record}', { record: record(rule).toLowerCase() }) : 'rejected'})</span>
                </li>
              ))}
            </ul>
          </section>
        )}
    </Block>
  );
}
