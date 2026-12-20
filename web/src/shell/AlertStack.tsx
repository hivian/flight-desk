import { useEffect, useRef, useState } from 'react';
import { STREAM_EVENT } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import type { DeskAlert, PriceAlert } from '../../../shared/schemas.ts';
import { listen } from '../api.ts';
import { chime } from '../chime.ts';
import { useNotificationPrefs } from '../settings/notification-prefs.ts';
import { priceAlertNotice } from './fill-notice.ts';

type Card = { id: string; title: string; body: string; tone: 'critical' | 'warning' };
const MAX_SHOWN = 4;
// The account at risk now; the rest (a report tomorrow, a dividend) is to know.
const CRITICAL = ['margin-low', 'day-loss:'];

// An alert's first line, bold for Discord, is its title.
const plain = (line: string) => line.replaceAll('**', '');
export function alertCard({ key, message, at }: DeskAlert): Card {
  const [first = '', ...rest] = message.split('\n');
  return { id: `${key}@${at}`, title: plain(first), body: rest.map(plain).join('\n'), tone: CRITICAL.some((prefix) => key.startsWith(prefix)) ? 'critical' : 'warning' };
}
export const priceAlertCard = (alert: PriceAlert): Card => ({
  id: `price:${alert.id}@${alert.triggeredAt ?? 0}`,
  title: t('Alerte de prix : {symbol}', { symbol: alert.symbol }),
  body: priceAlertNotice(alert).text,
  tone: 'warning',
});

// The alerts of the account's watch and the price alerts reached, as they come: on screen until closed, with a sound
// (Réglages › Notifications), and in the system's notifications while the page is hidden, when the browser allows them.
export function AlertStack() {
  const [prefs] = useNotificationPrefs();
  const [cards, setCards] = useState<Card[]>([]);
  const sound = useRef(prefs.alertSound);
  useEffect(() => {
    sound.current = prefs.alertSound;
  }, [prefs.alertSound]);
  useEffect(() => {
    const show = (card: Card) => {
      setCards((current) => [card, ...current.filter(({ id }) => id !== card.id)].slice(0, MAX_SHOWN));
      if (sound.current) chime(2);
      if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const notice = new Notification(card.title, { body: card.body, tag: card.id });
        notice.onclick = () => window.focus();
      }
    };
    const stopAlerts = listen<DeskAlert>(STREAM_EVENT.alert, (alert) => show(alertCard(alert)));
    const stopPrices = listen<PriceAlert>(STREAM_EVENT.priceAlert, (alert) => show(priceAlertCard(alert)));
    return () => {
      stopAlerts();
      stopPrices();
    };
  }, []);
  if (cards.length === 0) return null;
  return (
    <div className="fixed right-4 top-14 z-50 grid w-80 gap-2">
      {cards.map((card) => (
        <section key={card.id} role="alert" className={`rounded-control border bg-panel p-3 text-left shadow-dialog ${card.tone === 'critical' ? 'border-critical' : 'border-warning'}`}>
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-sm font-bold text-ink">{card.title}</h3>
            <button type="button" aria-label={t('Fermer l’alerte')} className="-mr-1 px-1 text-muted hover:text-ink" onClick={() => setCards((current) => current.filter(({ id }) => id !== card.id))}>
              ×
            </button>
          </div>
          {card.body && <p className="mt-1 whitespace-pre-line text-2xs text-ink-2">{card.body}</p>}
        </section>
      ))}
    </div>
  );
}
