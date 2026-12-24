import type { Db } from '../db/database.ts';
import { OBSERVATION_KEY_PREFIX, REVIEW_KEY_PREFIX } from '../coaching/review-requests.ts';
import type { Alert } from './alerts.ts';

export type AlertLog = ReturnType<typeof createAlertLog>;

export function createAlertLog(db: Db) {
  const insert = db.prepare('INSERT INTO alert (key, message, delivered, error, at) VALUES (?, ?, ?, ?, ?)');
  const lastDelivered = db.prepare<[string], { at: number | null }>('SELECT max(at) AS at FROM alert WHERE key = ? AND delivered = 1');
  const lastFailed = db.prepare<[string], { at: number | null }>('SELECT max(at) AS at FROM alert WHERE key = ? AND delivered = 0');
  const deliveredSince = db.prepare<[number, string, string, string, string, string], { message: string; sentAt: number }>(
    'SELECT message, at AS sentAt FROM alert WHERE delivered = 1 AND at >= ? AND key NOT LIKE ? AND key NOT LIKE ? AND key NOT LIKE ? AND key NOT LIKE ? AND key NOT LIKE ? ORDER BY at DESC',
  );
  return {
    record: ({ key, message }: Alert, error: string | null, at: number) => insert.run(key, message, error === null ? 1 : 0, error, at),
    lastDelivered: (key: string): number | null => lastDelivered.get(key)?.at ?? null,
    lastFailed: (key: string): number | null => lastFailed.get(key)?.at ?? null,
    // The alerts the trader received, newest first, once each: the page's, their copies to the webhook and by mail
    // left out (`hermes:`, those of Hermes' Discord bot, until 24 Dec. 2026); the requests to Hermes' coaching route (reviews, the observation's assessment) left out.
    deliveredSince: (since: number) => deliveredSince.all(since, `${REVIEW_KEY_PREFIX}%`, `${OBSERVATION_KEY_PREFIX}%`, 'webhook:%', 'hermes:%', 'mail:%'),
  };
}
