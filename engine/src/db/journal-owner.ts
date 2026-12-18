import { z } from 'zod';
import type { TradingMode } from '../../../shared/schemas.ts';
import type { Db } from './database.ts';
import { deskSetting } from './desk-setting.ts';

// Each journal belongs to the IBKR account that first opened it: its fills, trades, decisions and verdicts never take
// another account's. A desk pointed at the wrong gateway, or at the other account's journal, stops before reading any.
const owner = (db: Db) => deskSetting(db, 'journal_owner', z.object({ mode: z.enum(['paper', 'live']), accountId: z.string().min(1) }));

export const OTHER_ACCOUNT_JOURNAL =
  'Ce journal appartient à un autre compte IBKR que celui de la passerelle : rien n’est ouvert. Vérifie le port de la passerelle et DESK_DB_PATH / DESK_LIVE_DB_PATH.';

// The account's claim on its journal, written at its first opening; a refusal when the journal is another account's.
export function claimJournal(db: Db, mode: TradingMode, accountId: string): string | null {
  const setting = owner(db);
  const known = setting.read();
  if (!known) {
    setting.write({ mode, accountId });
    return null;
  }
  return known.mode === mode && known.accountId === accountId ? null : OTHER_ACCOUNT_JOURNAL;
}
