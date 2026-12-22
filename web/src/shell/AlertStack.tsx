import { Cross } from '../ui.tsx';
import { useEffect, useRef, useState } from 'react';
import { STREAM_EVENT } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import { alertNotice, isCritical, noteNotice, priceAlertNotice, priceAlertTitle } from '../../../shared/notices.ts';
import type { CoachingNote, DeskAlert, PriceAlert } from '../../../shared/schemas.ts';
import { Caduceus } from '../analyses/AnalysesPanel.tsx';
import { listen } from '../api.ts';
import { chime } from '../chime.ts';
import { useNotificationPrefs } from '../settings/notification-prefs.ts';

type Card = { id: string; title: string; body: string; tone: 'critical' | 'warning' | 'hermes'; note?: CoachingNote };
const BORDER: Record<Card['tone'], string> = { critical: 'border-critical', warning: 'border-warning', hermes: 'border-hermes/60' };
const MAX_SHOWN = 4;

const alertCard = (alert: DeskAlert): Card => ({ id: `${alert.key}@${alert.at}`, ...alertNotice(alert), tone: isCritical(alert) ? 'critical' : 'warning' });
const priceAlertCard = (alert: PriceAlert): Card => ({ id: `price:${alert.id}@${alert.triggeredAt ?? 0}`, title: priceAlertTitle(alert), body: priceAlertNotice(alert).text, tone: 'warning' });
const noteCard = (note: CoachingNote): Card => ({ id: `note:${note.id}`, ...noteNotice(note), tone: 'hermes', note });

// The alerts of the account's watch and the price alerts reached, as they come: on screen until closed, with a sound
// (Réglages › Notifications), and in the system's notifications while the page is hidden, when the browser allows them and
// the engine does not send them itself (its service worker there).
// The notes Hermes keeps in the journal the same way, in his colour and without a sound (a note is not urgent): a click
// opens the journal on the note's section (`onNote`).
export function AlertStack({ onNote }: { onNote: (note: CoachingNote) => void }) {
  const [prefs] = useNotificationPrefs();
  const [cards, setCards] = useState<Card[]>([]);
  const close = (id: string) => setCards((current) => current.filter((card) => card.id !== id));
  const openNote = useRef(onNote);
  openNote.current = onNote;
  const sound = useRef(prefs.alertSound);
  useEffect(() => {
    sound.current = prefs.alertSound;
  }, [prefs.alertSound]);
  useEffect(() => {
    const show = (card: Card) => {
      setCards((current) => [card, ...current.filter(({ id }) => id !== card.id)].slice(0, MAX_SHOWN));
      if (sound.current && card.tone !== 'hermes') chime(2);
      if (document.hidden && !navigator.serviceWorker?.controller && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const notice = new Notification(card.title, { body: card.body, tag: card.id });
        notice.onclick = () => {
          window.focus();
          if (card.note) openNote.current(card.note);
        };
      }
    };
    const stopAlerts = listen<DeskAlert>(STREAM_EVENT.alert, (alert) => show(alertCard(alert)));
    const stopPrices = listen<PriceAlert>(STREAM_EVENT.priceAlert, (alert) => show(priceAlertCard(alert)));
    const stopNotes = listen<CoachingNote>(STREAM_EVENT.note, (note) => show(noteCard(note)));
    return () => {
      stopAlerts();
      stopPrices();
      stopNotes();
    };
  }, []);
  if (cards.length === 0) return null;
  return (
    <div className="fixed right-4 top-14 z-50 grid w-80 gap-2 max-desk:top-[calc(env(safe-area-inset-top,0px)+8px)] max-desk:left-4 max-desk:w-auto">
      {cards.map(({ note, ...card }) =>
        note ? (
          <section key={card.id} role="status" className={`flex items-start gap-1 rounded-control border bg-panel p-1.5 text-left shadow-dialog ${BORDER[card.tone]}`}>
            <button
              type="button"
              onClick={() => {
                close(card.id);
                onNote(note);
              }}
              className="grid min-w-0 flex-1 gap-1 rounded-control p-1.5 text-left hover:bg-raised"
            >
              <span className="flex items-center gap-1.5 text-sm font-bold text-ink">
                <span className="shrink-0 text-hermes">
                  <Caduceus size={14} />
                </span>
                {card.title}
              </span>
              <span className="line-clamp-2 text-2xs text-ink-2">{card.body}</span>
            </button>
            <button type="button" aria-label={t('Fermer')} className="px-1 pt-1 text-muted hover:text-ink" onClick={() => close(card.id)}>
              <Cross letter="×" />
            </button>
          </section>
        ) : (
          <section key={card.id} role="alert" className={`rounded-control border bg-panel p-3 text-left shadow-dialog ${BORDER[card.tone]}`}>
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-bold text-ink">{card.title}</h3>
              <button type="button" aria-label={t('Fermer l’alerte')} className="-mr-1 px-1 text-muted hover:text-ink" onClick={() => close(card.id)}>
                <Cross letter="×" />
              </button>
            </div>
            {card.body && <p className="mt-1 whitespace-pre-line text-2xs text-ink-2">{card.body}</p>}
          </section>
        ),
      )}
    </div>
  );
}
