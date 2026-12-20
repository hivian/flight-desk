import { DAY_LOCK, isLimitKind, type LimitChange, type LimitChangeRecord, type LimitConfig } from '../../../shared/schemas.ts';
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
      const rows = latest.all();
      const changed = rows.filter((row) => isLimitKind(row.kind));
      const lock = rows.find((row) => row.kind === DAY_LOCK);
      return {
        ...defaults,
        limits: { ...defaults.limits, ...Object.fromEntries(changed.map((row) => [row.kind, row.value])) },
        ...(lock ? { dayLock: lock.value === 1 } : {}),
      };
    },
    change(change: LimitChange, at: number): void {
      insert.run({ ...change, at });
    },
    history: (): LimitChangeRecord[] => history.all().filter((row) => isLimitKind(row.kind) || row.kind === DAY_LOCK),
  };
}
