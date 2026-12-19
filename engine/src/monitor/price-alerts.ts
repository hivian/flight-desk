import { randomUUID } from 'node:crypto';
import { formatUnitPrice } from '../../../shared/format.ts';
import { MINUTE_MS } from '../../../shared/time.ts';
import type { PriceAlert, Quote, WatchItem } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';
import type { AlertLog } from './alert-log.ts';
import { clock, titled, type Alert } from './alerts.ts';
import type { Notify } from './hermes.ts';
import { CHANNEL_PREFIX, deliver, onChannel, ONCE } from './monitor.ts';
import { t } from '../../../shared/i18n.ts';

// The key of a price alert's message to Hermes: the alert's id after this prefix.
const PRICE_ALERT_KEY_PREFIX = 'price-alert:';

const COLUMNS =
  'id, symbol, currency, price, direction, note, repeat, created_at AS createdAt, triggered_at AS triggeredAt, triggered_price AS triggeredPrice';
type Row = Omit<PriceAlert, 'repeat'> & { repeat: number };
const alertOf = ({ repeat, ...row }: Row): PriceAlert => ({ ...row, repeat: repeat === 1 });
// An alert that triggers at each crossing waits this long before the next: a price hovering on its level would
// otherwise send a message at each quote.
// ponytail: a fixed pause; one per alert, or once per bar as TradingView, if 15 minutes misses crossings that matter.
export const REARM_MS = 15 * MINUTE_MS;

// The side the price must reach the alert from: up to it when it is set above the last price, down to it otherwise.
const directionOf = (price: number, lastPrice: number): PriceAlert['direction'] => (price >= lastPrice ? 'above' : 'below');
const reached = ({ price, direction }: PriceAlert, last: number) => (direction === 'above' ? last >= price : last <= price);

// The alerts in the lists' database, common to both accounts. Only an alert still waiting moves or goes.
export function createPriceAlertStore(db: Db) {
  const insert = db.prepare(
    `INSERT INTO price_alert (id, symbol, currency, primary_exchange, price, direction, created_at)
     VALUES (@id, @symbol, @currency, @primaryExchange, @price, @direction, @createdAt)`,
  );
  const waiting = db.prepare<[], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at IS NULL ORDER BY symbol, price`);
  const waitingOn = db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at IS NULL AND symbol = ?`);
  const armedOn = db.prepare<[string, number], Row>(
    `SELECT ${COLUMNS} FROM price_alert WHERE triggered_at IS NULL AND symbol = ? AND (rearm_at IS NULL OR rearm_at <= ?)`,
  );
  // The note and the repeat left as they are when the change does not give them; moved, an alert waits at once.
  const change = db.prepare(
    `UPDATE price_alert SET price = @price, direction = @direction, rearm_at = NULL,
       note = CASE WHEN @keepNote = 1 THEN note ELSE @note END, repeat = coalesce(@repeat, repeat)
     WHERE id = @id AND triggered_at IS NULL`,
  );
  // A crossing of an alert that repeats: kept as a triggered copy, the alert waiting for the price to cross back.
  const crossing = db.prepare(
    `INSERT INTO price_alert (id, symbol, currency, primary_exchange, price, direction, note, created_at, triggered_at, triggered_price)
     SELECT @copy, symbol, currency, primary_exchange, price, direction, note, created_at, @at, @last FROM price_alert WHERE id = @id`,
  );
  const rearm = db.prepare(
    `UPDATE price_alert SET direction = CASE direction WHEN 'above' THEN 'below' ELSE 'above' END, rearm_at = @rearmAt
     WHERE id = @id AND triggered_at IS NULL`,
  );
  const repeated = db.transaction((id: string, copy: string, at: number, last: number) => {
    crossing.run({ id, copy, at, last });
    rearm.run({ id, rearmAt: at + REARM_MS });
  });
  const remove = db.prepare('DELETE FROM price_alert WHERE id = ? AND triggered_at IS NULL');
  const trigger = db.prepare('UPDATE price_alert SET triggered_at = ?, triggered_price = ? WHERE id = ? AND triggered_at IS NULL');
  const untold = db.prepare<[number], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at >= ? AND notified_at IS NULL ORDER BY triggered_at`);
  const told = db.prepare('UPDATE price_alert SET notified_at = ? WHERE id = ?');
  const triggeredSince = db.prepare<[number], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at >= ? ORDER BY triggered_at`);
  const followed = db.prepare<[], WatchItem>('SELECT DISTINCT symbol, currency, primary_exchange AS primaryExchange FROM price_alert WHERE triggered_at IS NULL');

  return {
    waiting: () => waiting.all().map(alertOf),
    waitingOn: (symbol: string) => waitingOn.all(symbol).length > 0,
    add(stock: WatchItem, price: number, lastPrice: number, at: number): PriceAlert {
      const alert: PriceAlert = { id: randomUUID(), symbol: stock.symbol, currency: stock.currency, price, direction: directionOf(price, lastPrice), note: null, repeat: false, createdAt: at, triggeredAt: null, triggeredPrice: null };
      insert.run({ ...alert, primaryExchange: stock.primaryExchange });
      return alert;
    },
    change: (id: string, price: number, lastPrice: number, { note, repeat }: { note?: string | null; repeat?: boolean } = {}) =>
      change.run({
        id,
        price,
        direction: directionOf(price, lastPrice),
        keepNote: note === undefined ? 1 : 0,
        note: note ?? null,
        repeat: repeat === undefined ? null : Number(repeat),
      }).changes > 0,
    remove: (id: string) => remove.run(id).changes > 0,
    // The alerts on the quote's stock that it reaches, triggered: a one-off alert once and gone, one that repeats kept
    // as a triggered copy while it waits for the price to cross back. What is returned is what was triggered.
    reachedBy(quote: Quote, at: number): PriceAlert[] {
      return armedOn
        .all(quote.symbol, at)
        .map(alertOf)
        .filter((alert) => reached(alert, quote.last))
        .flatMap((alert) => {
          const triggered = { ...alert, triggeredAt: at, triggeredPrice: quote.last, repeat: false };
          if (!alert.repeat) return trigger.run(at, quote.last, alert.id).changes > 0 ? [triggered] : [];
          const copy = randomUUID();
          repeated(alert.id, copy, at, quote.last);
          return [{ ...triggered, id: copy }];
        });
    },
    // Triggered since `since`, and not told to Hermes yet.
    untold: (since: number) => untold.all(since).map(alertOf),
    told: (id: string, at: number) => void told.run(at, id),
    // Triggered since `since`, told to Hermes or not.
    reachedSince: (since: number) => triggeredSince.all(since).map(alertOf),
    // The stocks to keep following while an alert waits on them: their quotes are what triggers it.
    followed: () => followed.all(),
  };
}
export type PriceAlertStore = ReturnType<typeof createPriceAlertStore>;

export const priceAlertMessage = ({ id, symbol, currency, price, note, triggeredAt, triggeredPrice }: PriceAlert): Alert => ({
  key: `${PRICE_ALERT_KEY_PREFIX}${id}`,
  message: titled(
    t('{symbol} : alerte {price} déclenchée', { symbol, price: formatUnitPrice(price, currency) }),
    t('Cours {price} à {time}.', { price: formatUnitPrice(triggeredPrice ?? price, currency), time: clock(triggeredAt ?? 0) }),
    ...(note ? [note] : []),
  ),
});

// The alerts triggered within `since` and not told yet, sent to Hermes' alert route, each once; a failed send is tried
// again later, as the other alerts are.
export async function tellPriceAlerts(store: PriceAlertStore, notify: Notify, log: AlertLog, at: number, since: number): Promise<void> {
  const sent = await deliver(store.untold(since).map(priceAlertMessage), notify, log, at, ONCE);
  for (const { key } of sent) store.told(key.slice(PRICE_ALERT_KEY_PREFIX.length), at);
}

// The same alerts by mail, each once: the alert log keeps what mail sent, apart from Hermes.
export async function mailPriceAlerts(store: PriceAlertStore, notify: Notify, log: AlertLog, at: number, since: number): Promise<void> {
  await deliver(
    store.reachedSince(since).map((alert) => onChannel(CHANNEL_PREFIX.mail, priceAlertMessage(alert))),
    notify,
    log,
    at,
    ONCE,
  );
}
