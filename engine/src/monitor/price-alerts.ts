import { randomUUID } from 'node:crypto';
import { formatUnitPrice } from '../../../shared/format.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../../../shared/time.ts';
import type { Bar, CloseUnit, PriceAlert, Quote, WatchItem } from '../../../shared/schemas.ts';
import { CLOSE_UNIT_COPY } from '../../../shared/copy.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { regularEnd, type TradingHours } from '../broker/trading-hours.ts';
import type { Db } from '../db/database.ts';
import type { AlertLog } from './alert-log.ts';
import { clock, titled, type Alert } from './alerts.ts';
import type { Notify } from './hermes.ts';
import { CHANNEL_PREFIX, deliver, onChannel, ONCE } from './monitor.ts';
import { t } from '../../../shared/i18n.ts';

// The key of a price alert's message to Hermes: the alert's id after this prefix.
const PRICE_ALERT_KEY_PREFIX = 'price-alert:';

const COLUMNS =
  'id, symbol, currency, price, direction, note, repeat, close_unit AS closeUnit, created_at AS createdAt, triggered_at AS triggeredAt, triggered_price AS triggeredPrice';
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
    `INSERT INTO price_alert (id, symbol, currency, primary_exchange, price, direction, close_unit, created_at)
     VALUES (@id, @symbol, @currency, @primaryExchange, @price, @direction, @closeUnit, @createdAt)`,
  );
  const waiting = db.prepare<[], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at IS NULL ORDER BY symbol, price`);
  const waitingOn = db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at IS NULL AND symbol = ?`);
  const armedOn = db.prepare<[string, number], Row>(
    `SELECT ${COLUMNS} FROM price_alert WHERE triggered_at IS NULL AND symbol = ? AND close_unit IS NULL AND (rearm_at IS NULL OR rearm_at <= ?)`,
  );
  // since: the bars a close alert judges close after it.
  const closingOn = db.prepare<[string, string], Row & { since: number }>(
    `SELECT ${COLUMNS}, coalesce(rearm_at, created_at) AS since FROM price_alert WHERE triggered_at IS NULL AND symbol = ? AND close_unit = ?`,
  );
  const closeUnits = db.prepare<[], { symbol: string; unit: CloseUnit }>(
    'SELECT DISTINCT symbol, close_unit AS unit FROM price_alert WHERE triggered_at IS NULL AND close_unit IS NOT NULL',
  );
  // The note, the repeat and the unit left as they are when the change does not give them; moved, an alert waits at
  // once, a close alert for the bars that close from then on.
  const change = db.prepare(
    `UPDATE price_alert SET price = @price, direction = @direction, rearm_at = @at,
       note = CASE WHEN @keepNote = 1 THEN note ELSE @note END, repeat = coalesce(@repeat, repeat),
       close_unit = CASE WHEN @keepUnit = 1 THEN close_unit ELSE @closeUnit END
     WHERE id = @id AND triggered_at IS NULL`,
  );
  // A crossing of an alert that repeats: kept as a triggered copy, the alert waiting for the price to cross back.
  const crossing = db.prepare(
    `INSERT INTO price_alert (id, symbol, currency, primary_exchange, price, direction, note, close_unit, created_at, triggered_at, triggered_price)
     SELECT @copy, symbol, currency, primary_exchange, price, direction, note, close_unit, created_at, @at, @last FROM price_alert WHERE id = @id`,
  );
  const rearm = db.prepare(
    `UPDATE price_alert SET direction = CASE direction WHEN 'above' THEN 'below' ELSE 'above' END, rearm_at = @rearmAt
     WHERE id = @id AND triggered_at IS NULL`,
  );
  const repeated = db.transaction((id: string, copy: string, at: number, last: number, rearmAt: number) => {
    crossing.run({ id, copy, at, last });
    rearm.run({ id, rearmAt });
  });
  const remove = db.prepare('DELETE FROM price_alert WHERE id = ? AND triggered_at IS NULL');
  const trigger = db.prepare('UPDATE price_alert SET triggered_at = ?, triggered_price = ? WHERE id = ? AND triggered_at IS NULL');
  const untold = db.prepare<[number], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at >= ? AND notified_at IS NULL ORDER BY triggered_at`);
  const told = db.prepare('UPDATE price_alert SET notified_at = ? WHERE id = ?');
  const triggeredSince = db.prepare<[number], Row>(`SELECT ${COLUMNS} FROM price_alert WHERE triggered_at >= ? ORDER BY triggered_at`);
  const followed = db.prepare<[], WatchItem>('SELECT DISTINCT symbol, currency, primary_exchange AS primaryExchange FROM price_alert WHERE triggered_at IS NULL');
  // An alert reached at `price`: a one-off alert once and gone, one that repeats kept as a triggered copy while it waits,
  // from `rearmAt`, for the price to cross back. What is returned is what was triggered.
  const trip = (alert: PriceAlert, at: number, price: number, rearmAt: number): PriceAlert[] => {
    const triggered = { ...alert, triggeredAt: at, triggeredPrice: price, repeat: false };
    if (!alert.repeat) return trigger.run(at, price, alert.id).changes > 0 ? [triggered] : [];
    const copy = randomUUID();
    repeated(alert.id, copy, at, price, rearmAt);
    return [{ ...triggered, id: copy }];
  };

  return {
    waiting: () => waiting.all().map(alertOf),
    waitingOn: (symbol: string) => waitingOn.all(symbol).length > 0,
    add(stock: WatchItem, price: number, lastPrice: number, at: number, closeUnit: CloseUnit | null = null): PriceAlert {
      const alert: PriceAlert = { id: randomUUID(), symbol: stock.symbol, currency: stock.currency, price, direction: directionOf(price, lastPrice), note: null, repeat: false, closeUnit, createdAt: at, triggeredAt: null, triggeredPrice: null };
      insert.run({ ...alert, primaryExchange: stock.primaryExchange });
      return alert;
    },
    change: (id: string, price: number, lastPrice: number, at: number, { note, repeat, closeUnit }: { note?: string | null; repeat?: boolean; closeUnit?: CloseUnit | null } = {}) =>
      change.run({
        id,
        price,
        direction: directionOf(price, lastPrice),
        at,
        keepNote: note === undefined ? 1 : 0,
        note: note ?? null,
        repeat: repeat === undefined ? null : Number(repeat),
        keepUnit: closeUnit === undefined ? 1 : 0,
        closeUnit: closeUnit ?? null,
      }).changes > 0,
    remove: (id: string) => remove.run(id).changes > 0,
    // The touch alerts on the quote's stock that it reaches, triggered.
    reachedBy(quote: Quote, at: number): PriceAlert[] {
      return armedOn
        .all(quote.symbol, at)
        .map(alertOf)
        .filter((alert) => reached(alert, quote.last))
        .flatMap((alert) => trip(alert, at, quote.last, at + REARM_MS));
    },
    // The close alerts on the stock's unit that one of its closed bars ends beyond, triggered: the first bar closing
    // after the alert was set, moved or last crossed. One that repeats waits for the bars after that one.
    closedBeyond(symbol: string, unit: CloseUnit, closed: readonly ClosedBar[], at: number): PriceAlert[] {
      return closingOn.all(symbol, unit).flatMap(({ since, ...row }) => {
        const alert = alertOf(row);
        const bar = closed.find(({ end, close }) => end > since && reached(alert, close));
        return bar ? trip(alert, at, bar.close, bar.end) : [];
      });
    },
    // The stocks and units close alerts wait on.
    closeUnits: () => closeUnits.all(),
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

// A bar of a close alert's unit that has closed: its close, and when it ended.
type ClosedBar = { close: number; end: number };
// The bar the bell ends is read this long after it: the closing auction's price lands in it then (Euronext and Xetra
// uncross a few minutes after their close). ponytail: one wait for every exchange; per exchange if 10 min is too late.
const CLOSING_AUCTION_MS = 10 * MINUTE_MS;
const UNIT_MS: Record<CloseUnit, number> = { '5m': 5 * MINUTE_MS, '15m': 15 * MINUTE_MS, '30m': 30 * MINUTE_MS, '1h': HOUR_MS, '2h': 2 * HOUR_MS, '4h': 4 * HOUR_MS, '1D': DAY_MS };

// A unit's bars of the regular session, as the chart reads them: the ones closed by `at`, and when one may close next.
// A bar ends at its unit's end, at the next bar's start, or at the session's end when that comes first, a daily bar's
// always: its close is the session's, the extended hours apart. The next read: the earliest end still to come, or the
// unit's next boundary (an hour at most) when none is under way, for a bar that has not started yet.
function closesOf(bars: readonly Bar[], unit: CloseUnit, hours: TradingHours | null, at: number): { closed: ClosedBar[]; next: number } {
  const unitMs = UNIT_MS[unit];
  const step = Math.min(unitMs, HOUR_MS);
  let next = Math.floor(at / step) * step + step;
  const closed = bars.flatMap((bar, i) => {
    const bell = hours ? regularEnd(hours, bar.time, unit === '1D') : null;
    const cut = bell !== null && bell > bar.time && bell <= bar.time + unitMs;
    const end = Math.min(cut ? bell : bar.time + unitMs, bars[i + 1]?.time ?? Infinity);
    const ready = cut && end === bell ? end + CLOSING_AUCTION_MS : end;
    if (ready <= at) return [{ close: bar.close, end }];
    next = Math.min(next, ready);
    return [];
  });
  return { closed, next };
}

// The close alerts judged, on the bars the chart reads, each time a bar of their unit may have closed: the broker is
// asked again for a stock's unit only then, not at each pass.
export function createCloseWatch(store: PriceAlertStore, gateway: Pick<BrokerGateway, 'bars' | 'tradingHours'>) {
  const due = new Map<string, number>();
  return async (at: number): Promise<PriceAlert[]> => {
    const triggered: PriceAlert[] = [];
    for (const { symbol, unit } of store.closeUnits()) {
      const key = `${symbol}|${unit}`;
      if ((due.get(key) ?? 0) > at) continue;
      // Not read (gateway cut off): asked again at the next pass.
      const bars = await gateway.bars(symbol, unit, undefined, 'regular').catch(() => null);
      if (!bars) continue;
      const { closed, next } = closesOf(bars, unit, gateway.tradingHours?.(symbol) ?? null, at);
      due.set(key, next);
      triggered.push(...store.closedBeyond(symbol, unit, closed, at));
    }
    return triggered;
  };
}

export const priceAlertMessage = ({ id, symbol, currency, price, note, closeUnit, triggeredAt, triggeredPrice }: PriceAlert): Alert => {
  const reachedAt = { price: formatUnitPrice(triggeredPrice ?? price, currency), time: clock(triggeredAt ?? 0) };
  return {
    key: `${PRICE_ALERT_KEY_PREFIX}${id}`,
    message: titled(
      t('{symbol} : alerte {price} déclenchée', { symbol, price: formatUnitPrice(price, currency) }),
      closeUnit ? t('Clôture {unit} à {price} ({time}).', { unit: CLOSE_UNIT_COPY[closeUnit], ...reachedAt }) : t('Cours {price} à {time}.', reachedAt),
      ...(note ? [note] : []),
    ),
  };
};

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
