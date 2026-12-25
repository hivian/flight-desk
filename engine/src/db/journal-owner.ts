import { z } from 'zod';
import type { TradingMode } from '../../../shared/schemas.ts';
import type { Db } from './database.ts';
import { deskSetting } from './desk-setting.ts';

// Each journal belongs to the IBKR account that first opened it: its fills, trades, decisions and verdicts never take
// another account's. A desk pointed at the wrong gateway, or at the other account's journal, stops before reading any.
const owner = (db: Db) => deskSetting(db, 'journal_owner', z.object({ mode: z.enum(['paper', 'live']), accountId: z.string().min(1) }));

export const OTHER_ACCOUNT_JOURNAL =
  'This journal belongs to another IBKR account than the gateway’s: nothing was opened. Check the gateway’s port and DESK_DB_PATH / DESK_LIVE_DB_PATH.';

// A refusal when the journal is another account's, before anything is opened on it.
export function journalRefusal(db: Db, mode: TradingMode, accountId: string): string | null {
  const known = owner(db).read();
  return !known || (known.mode === mode && known.accountId === accountId) ? null : OTHER_ACCOUNT_JOURNAL;
}

// The account's claim on its journal, written at its first opening: never by a login given up before it.
export function claimJournal(db: Db, mode: TradingMode, accountId: string): void {
  const setting = owner(db);
  if (!setting.read()) setting.write({ mode, accountId });
}
