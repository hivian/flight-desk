import { STREAM_EVENT } from './api.ts';
import { CLOSE_UNIT_COPY, NOTE_LABEL } from './copy.ts';
import { formatCount, formatUnitPrice } from './format.ts';
import { t } from './text.ts';
import { NOTICE_PLACES, NotificationPrefs, type ChartAnalysis, type CoachingKind, type CoachingNote, type DeskAlert, type FillEvent, type NoticeKind, type NoticePlace, type NoticeTarget, type PriceAlert } from './schemas.ts';

// What the desk tells the trader as it happens, worded once: on the page (AlertStack, the foot notice) and in the
// notifications of their devices (engine/src/monitor/devices.ts).
export type FootNotice = { text: string; tone: 'good' | 'critical' | 'warning' };

const fillTitle = (fill: FillEvent) => {
  const what: string =
    fill.role === 'entry' ? 'entry filled' : fill.role === 'stop' ? 'stop filled' : fill.role === 'target' ? 'target reached' : fill.action === 'BUY' ? 'buy filled' : 'sale filled';
  return { symbol: fill.symbol, what };
};
const fillFigures = (fill: FillEvent) => ({ qty: formatCount(fill.qty), price: formatUnitPrice(fill.price, fill.currency) });
// A fill in a line at the foot of the screen: what it did when known, the side alone otherwise; a stop hit in red.
export const fillNotice = (fill: FillEvent): FootNotice => ({
  text: t('{symbol}: {what}, {qty} shares at {price}.', { ...fillTitle(fill), ...fillFigures(fill) }),
  tone: fill.role === 'stop' ? 'critical' : 'good',
});

// A price alert reached, in the alerts' amber: its level, the quote or the close that reached it, and its note.
export function priceAlertNotice({ symbol, currency, price, closeUnit, triggeredPrice, note }: PriceAlert): FootNotice {
  const prices = { symbol, price: formatUnitPrice(price, currency), at: formatUnitPrice(triggeredPrice ?? price, currency) };
  const reached = closeUnit ? t('{symbol}: alert {price} triggered, {unit} close at {at}.', { ...prices, unit: CLOSE_UNIT_COPY[closeUnit] }) : t('{symbol}: alert {price} triggered at {at}.', prices);
  return { text: `${reached}${note ? ` ${note}` : ''}`, tone: 'warning' };
}
export const priceAlertTitle = ({ symbol }: PriceAlert) => t('Price alert: {symbol}', { symbol });

// Whether the trader takes this kind there (Settings › Notifications); as at first while the preference is unreadable.
export const wants = (pref: unknown, place: NoticePlace, kind: NoticeKind): boolean => {
  const prefs = NotificationPrefs.safeParse(pref ?? {}).data ?? NotificationPrefs.parse({});
  return kind === 'dayLoss' ? prefs.dayLoss.includes(place) : prefs[place].includes(kind);
};

// The choices as written over the ones kept. A page opened before the day loss had its own line writes them without it, even
// untouched, on coming back to the front: the day loss stays as chosen, but where that page changes the line they shared.
export function keepDayLoss(written: unknown, kept: unknown): unknown {
  const [next, before] = [NotificationPrefs.safeParse(written).data, NotificationPrefs.safeParse(kept).data];
  if (!next || !before || 'dayLoss' in (written as object)) return written;
  const shared = (prefs: NotificationPrefs, place: NoticePlace) => prefs[place].includes('account');
  return { ...(written as object), dayLoss: NOTICE_PLACES.dayLoss.filter((place) => (shared(next, place) === shared(before, place) ? before : next).dayLoss.includes(place)) };
}

// The account at risk now; the rest (a report tomorrow, a dividend) is to know, about the stock its key names.
export const isCritical = ({ key }: Pick<DeskAlert, 'key'>) => key === 'margin-low' || key.startsWith('day-loss:');
export const alertKind = (alert: Pick<DeskAlert, 'key'>): NoticeKind => (!isCritical(alert) ? 'events' : alert.key === 'margin-low' ? 'account' : 'dayLoss');
// The observation month's review goes with the week's.
export const noteKind = (kind: CoachingKind): NoticeKind => (kind === 'review' ? 'weekly' : kind);
// An alert's first line, in bold, is its title.
export function alertNotice({ message }: Pick<DeskAlert, 'message'>) {
  const [title = '', ...rest] = message.split('\n').map((line) => line.replaceAll('**', ''));
  return { title, body: rest.join('\n') };
}

// The first line of Hermes' words that says something, the marks of its titles and its bold left out.
const firstLine = (text: string) => text.split('\n').map((line) => line.replace(/[#*]/g, '').trim()).find(Boolean) ?? '';
// A note Hermes just kept: its kind, its stock, its first line.
export function noteNotice(note: CoachingNote) {
  const kind = NOTE_LABEL[note.kind];
  return { title: note.symbol ? t('Hermes: {kind} on {symbol}', { kind, symbol: note.symbol }) : t('Hermes: {kind}', { kind }), body: firstLine(note.body) };
}
// The verdict of an analysis: the first line that is no title.
export const verdictOf = (answer: string | null) => firstLine((answer ?? '').split('\n').filter((line) => !line.startsWith('#')).join('\n'));

// A notification of the system: `tag`, the one it takes the place of; `open`, what the desk shows when it is touched.
export type Notice = { kind: NoticeKind; title: string; body: string; tag: string; open: NoticeTarget };
// What a trader away from the desk is told, out of all it says to its pages; the rest (quotes, drawings…) is null.
export function noticeOf(event: string, data: unknown): Notice | null {
  switch (event) {
    case STREAM_EVENT.fill: {
      const fill = data as FillEvent;
      return { kind: 'fill', title: t('{symbol}: {what}', fillTitle(fill)), body: t('{qty} shares at {price}.', fillFigures(fill)), tag: `fill:${fill.symbol}:${fill.at}`, open: { page: 'trades', symbol: fill.symbol } };
    }
    case STREAM_EVENT.alert: {
      const alert = data as DeskAlert;
      return { kind: alertKind(alert), ...alertNotice(alert), tag: alert.key, open: isCritical(alert) ? { page: 'now' } : { page: 'chart', symbol: alert.key.split(':')[1] } };
    }
    case STREAM_EVENT.priceAlert: {
      const alert = data as PriceAlert;
      return { kind: 'price', title: priceAlertTitle(alert), body: priceAlertNotice(alert).text, tag: `price:${alert.id}`, open: { page: 'chart', symbol: alert.symbol } };
    }
    case STREAM_EVENT.note: {
      const note = data as CoachingNote;
      // One a kind: Sunday's notes, one a stock, come one after another.
      return { kind: noteKind(note.kind), ...noteNotice(note), tag: `note:${note.kind}`, open: { page: 'journal', note: { kind: note.kind, symbol: note.symbol } } };
    }
    case STREAM_EVENT.analysis: {
      const { id, symbol, period, status, answer } = data as ChartAnalysis;
      if (status === 'pending') return null;
      return {
        kind: 'analysis',
        title: status === 'failed' ? t('No answer from Hermes on {symbol}', { symbol }) : t('Hermes answered on {symbol}', { symbol }),
        body: status === 'failed' ? (answer ?? '') : verdictOf(answer),
        tag: `analysis:${id}`,
        open: { page: 'hermes', analysis: { id, symbol, period } },
      };
    }
    default:
      return null;
  }
}
