import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { DataKeysChange, DataSourcesStatus, NewsFeedState } from '../../../shared/schemas.ts';

// The keys of the optional data sources, given in the page (the onboarding, Réglages › Données): Alpaca's for the news
// tab, Eulerpool's for the fundamentals (their indicators and the fundamental analysis). Kept in a file of their own
// readable by its owner alone, never sent back to the browser. A key still in .env, where they were set before the page
// took them, is moved into the file at the start when the file has none for its source: the page then holds it.
// ponytail: a key taken off in the page comes back at the next start while it is still in .env; the log says to remove it.
const AlpacaKeys = z.object({ key: z.string(), secret: z.string() });
const Stored = z.object({ alpaca: AlpacaKeys.nullable().default(null), eulerpool: z.string().nullable().default(null) });
type Stored = z.infer<typeof Stored>;
export type AlpacaKeys = z.infer<typeof AlpacaKeys>;
const OWNER_ONLY = 0o600;
const NONE: Stored = { alpaca: null, eulerpool: null };

// Written whole then moved in place, readable by its owner alone: a crash halfway leaves the previous file.
export function saveOwnerOnly(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, text, { mode: OWNER_ONLY });
  chmodSync(temporary, OWNER_ONLY);
  renameSync(temporary, file);
}

export function createDataKeys(file: string, env: { alpaca: AlpacaKeys | null; eulerpool: string | null }) {
  // An unreadable file gives no key: the sources stay off until they are given again.
  let stored: Stored = NONE;
  try {
    if (existsSync(file)) stored = Stored.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    stored = NONE;
  }
  const save = () => saveOwnerOnly(file, JSON.stringify(stored));
  const imported = (stored.alpaca === null && env.alpaca !== null) || (stored.eulerpool === null && env.eulerpool !== null);
  if (imported) {
    stored = { alpaca: stored.alpaca ?? env.alpaca, eulerpool: stored.eulerpool ?? env.eulerpool };
    save();
  }
  return {
    // Some key taken from .env at this start, for the engine to say they can be removed from it.
    imported,
    alpaca: () => stored.alpaca,
    eulerpool: () => stored.eulerpool,
    // What changed, for the sources to be made again from it.
    change(change: DataKeysChange): { news: boolean; fundamentals: boolean } {
      const news = change.alpaca !== undefined;
      const fundamentals = change.eulerpool !== undefined;
      stored = { alpaca: news ? (change.alpaca ?? null) : stored.alpaca, eulerpool: fundamentals ? (change.eulerpool ?? null) : stored.eulerpool };
      save();
      return { news, fundamentals };
    },
    status(news: NewsFeedState): DataSourcesStatus {
      return {
        news: { configured: stored.alpaca !== null, state: news.state, problem: news.problem },
        fundamentals: { configured: stored.eulerpool !== null },
      };
    },
  };
}
export type DataKeys = ReturnType<typeof createDataKeys>;
