import { isLimitKind, type LimitChange, type LimitChangeRecord, type LimitConfig } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

export { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';


export function createLimitStore(db: Db, defaults: LimitConfig) {
  const insert = db.prepare('INSERT INTO risk_limit_change (kind, value, reason, at) VALUES (@kind, @value, @reason, @at)');
  const latest = db.prepare<[], { kind: string; value: number }>(
    'SELECT kind, value FROM risk_limit_change WHERE id IN (SELECT max(id) FROM risk_limit_change GROUP BY kind)',
  );
  const history = db.prepare<[], LimitChangeRecord>('SELECT kind, value, reason, at FROM risk_limit_change ORDER BY id DESC');

  return {
    current(): LimitConfig {
      const changed = latest.all().filter((row) => isLimitKind(row.kind));
      return { ...defaults, limits: { ...defaults.limits, ...Object.fromEntries(changed.map((row) => [row.kind, row.value])) } };
    },
    change(change: LimitChange, at: number): void {
      insert.run({ ...change, at });
    },
    history: (): LimitChangeRecord[] => history.all().filter((row) => isLimitKind(row.kind)),
  };
}
