import { randomUUID } from 'node:crypto';
import type { RuleDecision, RuleStatus, TradingRule } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

export type RulesStore = ReturnType<typeof createRulesStore>;

// Hermes proposes a rule at a time it sees a pattern; a backlog of proposals would only be noise.
export const MAX_PROPOSED = 5;
type Row = Omit<TradingRule, 'judged' | 'broken'>;
const NEXT: Record<RuleStatus, readonly RuleDecision['status'][]> = { proposed: ['adopted', 'rejected'], adopted: ['retired'], rejected: [], retired: [] };

type DecideResult = { kind: 'done' } | { kind: 'missing' } | { kind: 'refused'; from: RuleStatus };

export function createRulesStore(db: Db) {
  const selectRules = db.prepare<[], Row>(
    `SELECT id, text, reason, author, status, proposed_at AS proposedAt, decided_at AS decidedAt
     FROM trading_rule ORDER BY proposed_at DESC, id`,
  );
  const selectRule = db.prepare<[string], Row>(
    'SELECT id, text, reason, author, status, proposed_at AS proposedAt, decided_at AS decidedAt FROM trading_rule WHERE id = ?',
  );
  const insertRule = db.prepare(
    'INSERT INTO trading_rule (id, text, reason, author, status, proposed_at, decided_at) VALUES (@id, @text, @reason, @author, @status, @proposedAt, @decidedAt)',
  );
  const updateStatus = db.prepare('UPDATE trading_rule SET status = ?, decided_at = ? WHERE id = ?');
  const selectReviews = db.prepare<[], { reviewedAt: number; brokenRules: string }>('SELECT reviewed_at AS reviewedAt, broken_rules AS brokenRules FROM trade_review');
  const countProposed = db.prepare<[], { n: number }>("SELECT count(*) AS n FROM trading_rule WHERE status = 'proposed'");

  const insert = (row: Row) => {
    insertRule.run(row);
    return row.id;
  };

  return {
    // Each rule with the verdicts written since it was adopted, and how many of them found it broken.
    all(): TradingRule[] {
      const reviews = selectReviews.all().map((r) => ({ at: r.reviewedAt, broken: JSON.parse(r.brokenRules) as string[] }));
      return selectRules.all().map((rule) => {
        const since = rule.status === 'adopted' || rule.status === 'retired' ? (rule.decidedAt ?? rule.proposedAt) : null;
        const judged = since === null ? [] : reviews.filter((r) => r.at >= since);
        return { ...rule, judged: judged.length, broken: judged.filter((r) => r.broken.includes(rule.id)).length };
      });
    },
    adopted: (): Row[] => selectRules.all().filter((rule) => rule.status === 'adopted'),
    // Null when too many proposals already wait for the trader.
    propose(text: string, reason: string, at: number): string | null {
      if ((countProposed.get()?.n ?? 0) >= MAX_PROPOSED) return null;
      return insert({ id: randomUUID(), text, reason, author: 'hermes', status: 'proposed', proposedAt: at, decidedAt: null });
    },
    // The trader's own rule, adopted as written.
    add: (text: string, at: number) => insert({ id: randomUUID(), text, reason: null, author: 'trader', status: 'adopted', proposedAt: at, decidedAt: at }),
    decide(id: string, status: RuleDecision['status'], at: number): DecideResult {
      const rule = selectRule.get(id);
      if (!rule) return { kind: 'missing' };
      if (!NEXT[rule.status].includes(status)) return { kind: 'refused', from: rule.status };
      updateStatus.run(status, at, id);
      return { kind: 'done' };
    },
  };
}
