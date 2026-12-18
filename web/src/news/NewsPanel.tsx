import { useEffect, useMemo, useRef, useState } from 'react';
import { STREAM_EVENT } from '../../../shared/api.ts';
import { isCritical } from '../../../shared/news-rules.ts';
import type { NewsCategory, NewsFeedState, NewsItem } from '../../../shared/schemas.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../../../shared/time.ts';
import { listen } from '../api.ts';
import { Annunciator } from '../shell/Brand.tsx';
import { DATA_SETTINGS_BLOCK, openSettings } from '../shell/open-settings.ts';
import { storiesOf } from './similar-headlines.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

// Each category its series colour, in the palette's order: the mark beside the headline, never the text.
const CATEGORY: Record<NewsCategory, { label: string; color: string }> = translated({
  macro: { label: msg('Macro'), color: 'var(--color-series-6)' },
  markets: { label: msg('Marchés'), color: 'var(--color-series-3)' },
  movers: { label: msg('Mouvements'), color: 'var(--color-series-2)' },
  analyst: { label: msg('Analystes'), color: 'var(--color-series-4)' },
  crypto: { label: msg('Crypto'), color: 'var(--color-series-1)' },
  other: { label: msg('Autres'), color: 'var(--color-series-5)' },
});
const ALERTS_KEY = 'flight-desk:news-alerts';
const READ_KEY = 'flight-desk:news-read';
// A burst of critical headlines notifies for its first few only, and rings once.
const ALERTS_PER_BURST = 3;
// The least time between two rings: a release, a decision or a result comes in several headlines.
const RING_GAP_MS = 60_000;
const SUMMARY_LENGTH = 200;
// How long a headline read as the tab opens stays lit: the length of the news-fresh animation, set here for the
// stylesheet (--news-fresh). Lit no longer, it is not lit again each time the hidden panel shows.
const FRESH_MS = 4_000;
document.documentElement.style.setProperty('--news-fresh', `${FRESH_MS}ms`);
// The tickers shown on a headline before the rest is cut.
const SYMBOLS_SHOWN = 3;
// How often the ages of the headlines are told again.
const CLOCK_MS = 30_000;
// The header's toggles, as chips: ruled while off, in the selection's cyan while on, the colour of the trader's tickers.
const chip = (on: boolean) =>
  `flex items-center gap-1 rounded-control border px-1.5 py-0.5 text-2xs ${on ? 'border-set bg-set/15 text-ink' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink'}`;
const NO_KEYS = msg('News coupées : elles demandent une clé Alpaca, gratuite.');

const ageOf = (iso: string, now: number) => {
  const ms = Math.max(0, now - Date.parse(iso));
  if (ms < MINUTE_MS) return t('à l’instant');
  if (ms < HOUR_MS) return t('{n} min', { n: Math.floor(ms / MINUTE_MS) });
  if (ms < DAY_MS) return t('{h} h', { h: Math.floor(ms / HOUR_MS) });
  return t('{n} j', { n: Math.floor(ms / DAY_MS) });
};

const readAlerts = () => {
  try {
    return localStorage.getItem(ALERTS_KEY) === '1';
  } catch {
    return false;
  }
};

// Two short tones, as a trading floor's squawk box: A5 then E6, a fifth apart, each a tenth of a second.
const TONE = { frequenciesHz: [880, 1320], ringGapS: 0.28, toneGapS: 0.09, attackS: 0.01, decayS: 0.12, lengthS: 0.13, peakGain: 0.18, silence: 0.0001 };
function ring(audio: AudioContext, count: number) {
  for (let n = 0; n < count; n++) {
    TONE.frequenciesHz.forEach((frequency, i) => {
      const start = audio.currentTime + n * TONE.ringGapS + i * TONE.toneGapS;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(TONE.peakGain, start + TONE.attackS);
      gain.gain.exponentialRampToValueAtTime(TONE.silence, start + TONE.decayS);
      tone.connect(gain).connect(audio.destination);
      tone.start(start);
      tone.stop(start + TONE.lengthS);
    });
  }
}

function notify(item: NewsItem) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const summary = item.summary.trim();
  const notification = new Notification(item.headline, {
    body: summary.length > SUMMARY_LENGTH ? `${summary.slice(0, SUMMARY_LENGTH - 1)}…` : summary || undefined,
    tag: String(item.id),
  });
  notification.onclick = () => {
    window.focus();
    if (item.url) window.open(item.url, '_blank', 'noopener');
    notification.close();
  };
}

const readIds = (): ReadonlySet<number> => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(READ_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((id): id is number => typeof id === 'number') : []);
  } catch {
    return new Set();
  }
};

// Whether the page is on screen: a headline arriving while the browser shows another tab stays unread.
function usePageVisible() {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  return visible;
}

export type News = ReturnType<typeof useNews>;

// The headlines from the engine, and how many are not read yet: read once the news tab is on screen, and kept read in
// this browser. The ones read as the tab opens are lit a moment.
export function useNews(shown: boolean) {
  const [feed, setFeed] = useState<NewsFeedState | null>(null);
  const [read, setRead] = useState(readIds);
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const onScreen = usePageVisible() && shown;
  useEffect(() => listen<NewsFeedState>(STREAM_EVENT.news, setFeed), []);
  const unread = useMemo(() => feed?.items.filter((item) => !read.has(item.id)) ?? [], [feed, read]);
  useEffect(() => {
    if (!onScreen || !feed || unread.length === 0) return;
    setFresh(new Set(unread.map((item) => item.id)));
    // Only the headlines still kept: the read ones leave the list with them.
    const all = feed.items.map((item) => item.id);
    setRead(new Set(all));
    try {
      localStorage.setItem(READ_KEY, JSON.stringify(all));
    } catch {
      // Blocked storage: the headlines stay read until the page closes.
    }
  }, [onScreen, feed, unread]);
  useEffect(() => {
    if (fresh.size === 0) return;
    const done = setTimeout(() => setFresh(new Set()), FRESH_MS);
    return () => clearTimeout(done);
  }, [fresh]);
  return { feed, unread: unread.length, fresh };
}

// The tab's name, with the count of the headlines not read yet.
export const NewsTabLabel = ({ unread }: { unread: number }) => (
  <span className="inline-flex items-center gap-1">
    News{' '}
    {/* A count, not an alarm: the same quiet pill as the indicators' on the top bar. */}
    {unread > 0 && (
      <span className="rounded-full bg-raised px-1.5 text-[10px] leading-[14px] tabular-nums text-ink-2">
        {unread}
        <span className="sr-only"> non lue{unread > 1 ? 's' : ''}</span>
      </span>
    )}
  </span>
);

// Benzinga's headlines that move markets, as they come, through the engine. Mounted while the desk is open, shown or
// not: a headline rings even while the ticket is on screen.
// `mine`: the stocks of the positions and lists, as Benzinga names them; `held`: those of the positions alone.
export function NewsPanel({ news, hidden, mine, held }: { news: News; hidden: boolean; mine: ReadonlySet<string>; held: ReadonlySet<string> }) {
  const { feed, fresh } = news;
  const [filter, setFilter] = useState<NewsCategory | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const lastRing = useRef(0);
  const [alerts, setAlerts] = useState(readAlerts);
  const [now, setNow] = useState(Date.now);
  const audio = useRef<AudioContext | null>(null);
  // The headlines already on screen: the first ones the stream gives, and every one after, alert no more.
  const seen = useRef<Set<number> | null>(null);

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(clock);
  }, []);

  useEffect(() => {
    if (!feed) return;
    const known = seen.current;
    seen.current = new Set(feed.items.map((item) => item.id));
    if (!known) return;
    const arrived = feed.items.filter((item) => !known.has(item.id));
    if (arrived.length === 0) return;
    setNow(Date.now());
    if (!alerts) return;
    // Only the critical ones alert: a major figure released, a rate decision, news of a position.
    const critical = arrived.filter((item) => isCritical(item, held)).slice(0, ALERTS_PER_BURST);
    if (critical.length === 0) return;
    critical.forEach(notify);
    // A suspended sound would ring later, out of time: it rings only while awake.
    if (audio.current?.state !== 'running' || Date.now() - lastRing.current < RING_GAP_MS) return;
    lastRing.current = Date.now();
    ring(audio.current, 1);
  }, [feed, alerts, held]);

  // The browser suspends sound until a gesture on the page: any click or key wakes it again.
  useEffect(() => {
    if (!alerts) return;
    const wake = () => void (audio.current?.state === 'suspended' && audio.current.resume().catch(() => undefined));
    const options = { capture: true, passive: true };
    document.addEventListener('pointerdown', wake, options);
    document.addEventListener('keydown', wake, options);
    return () => {
      document.removeEventListener('pointerdown', wake, options);
      document.removeEventListener('keydown', wake, options);
    };
  }, [alerts]);

  const toggleAlerts = async () => {
    const next = !alerts;
    if (next) {
      audio.current ??= new AudioContext();
      await audio.current.resume().catch(() => undefined);
      ring(audio.current, 1);
      if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission().catch(() => undefined);
    }
    setAlerts(next);
    try {
      localStorage.setItem(ALERTS_KEY, next ? '1' : '0');
    } catch {
      // Blocked storage: the choice lasts until the page closes.
    }
  };
  // Restored from an earlier visit: the sound comes back with the first gesture on the page.
  useEffect(() => {
    if (alerts) audio.current ??= new AudioContext();
  }, [alerts]);

  const stories = useMemo(() => storiesOf(feed?.items ?? []), [feed]);
  // Mes valeurs: the positions held only, not the lists.
  const shown = stories.filter(({ item }) => (!filter || item.category === filter) && (!onlyMine || item.symbols.some((symbol) => held.has(symbol))));
  const notifications = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

  return (
    <div className={hidden ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      <div className="flex items-center gap-2 border-b border-rule px-3 py-2">
        {feed?.state === 'live' && <Annunciator lamp="green">{t('En direct')}</Annunciator>}
        {feed?.state === 'offline' && (
          <Annunciator lamp="amber" title={feed.problem ?? t('Flux Alpaca coupé : le moteur se reconnecte.')}>
            {t('Hors ligne')}
          </Annunciator>
        )}
        {filter && (
          <button
            type="button"
            onClick={() => setFilter(null)}
            title={t('Retirer le filtre')}
            className="flex items-center gap-1.5 rounded-control border border-rule px-1.5 text-2xs text-ink-2 hover:text-ink"
          >
            <span className="h-2 w-0.5 rounded-full" style={{ background: CATEGORY[filter].color }} />
            {CATEGORY[filter].label} ✕
          </button>
        )}
        {feed && feed.state !== 'off' && (
          <button
            type="button"
            onClick={() => setOnlyMine((current) => !current)}
            aria-pressed={onlyMine}
            title={onlyMine ? t('Afficher toutes les news') : t('N’afficher que les news de tes positions en cours')}
            className={chip(onlyMine)}
          >
            <FilterIcon on={onlyMine} /> Mes valeurs
          </button>
        )}
        {feed && feed.state !== 'off' && (
          <button
            type="button"
            onClick={() => void toggleAlerts()}
            aria-pressed={alerts}
            title={
              alerts
                ? notifications === 'granted'
                  ? t('Couper le son et les notifications des news critiques')
                  : t('Couper le son des news critiques (notifications refusées par le navigateur)')
                : t('Sonner pour les news critiques, avec une notification : chiffres macro majeurs, décisions de taux, news de tes positions')
            }
            className={`ml-auto ${chip(alerts)}`}
          >
            <BellIcon on={alerts} /> {alerts ? t('Son') : t('Muet')}
          </button>
        )}
      </div>
      {feed?.state === 'offline' && feed.problem && <p className="border-b border-rule px-3 py-2 text-2xs text-ink-2">{feed.problem}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!feed ? (
          <p className="px-3 py-6 text-muted">{t('Connexion aux news…')}</p>
        ) : feed.state === 'off' ? (
          <div className="grid justify-items-start gap-2 px-3 py-6 text-muted">
            <p>{t(NO_KEYS)}</p>
            <button type="button" className="text-set underline" onClick={() => openSettings(DATA_SETTINGS_BLOCK)}>
              {t('Ajouter la clé Alpaca dans Réglages › Données')}
            </button>
          </div>
        ) : shown.length === 0 ? (
          <p className="px-3 py-6 text-muted">{onlyMine ? t('Aucune news sur tes positions en cours.') : filter ? t('Aucune news dans cette catégorie.') : t('En attente des premières news.')}</p>
        ) : (
          <ul>
            {shown.map(({ item, retold }) => {
              const category = CATEGORY[item.category];
              return (
                <li
                  key={item.id}
                  className={`border-b border-l-2 border-b-rule px-3 py-2 ${fresh.has(item.id) ? 'news-fresh' : ''}`}
                  style={{ borderLeftColor: category.color }}
                >
                  <div className="flex items-baseline gap-2 text-2xs text-muted">
                    <button
                      type="button"
                      onClick={() => setFilter((current) => (current === item.category ? null : item.category))}
                      aria-pressed={filter === item.category}
                      title={t('N’afficher que : {category}', { category: category.label })}
                      className="text-ink-2 hover:text-ink hover:underline"
                    >
                      {category.label}
                    </button>
                    {retold > 0 && <span title={t('Même news reprise dans la demi-heure')}>+{t('{count} similaire', { count: retold })}</span>}
                    <span className="ml-auto tabular-nums whitespace-nowrap">{ageOf(item.createdAt, now)}</span>
                  </div>
                  {item.url ? (
                    <a href={item.url} target="_blank" rel="noopener noreferrer" className="line-clamp-2 text-ink hover:underline">
                      {item.headline}
                    </a>
                  ) : (
                    <p className="line-clamp-2 text-ink">{item.headline}</p>
                  )}
                  {item.symbols.length > 0 && (
                    <div className="mt-0.5 flex flex-wrap gap-x-2 text-2xs font-bold text-ink-2">
                      {item.symbols.slice(0, SYMBOLS_SHOWN).map((symbol) => (
                        <span key={symbol} className={mine.has(symbol) ? 'text-set' : undefined} title={mine.has(symbol) ? (held.has(symbol) ? t('En position') : t('Dans tes watchlists')) : undefined}>
                          {symbol}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

const FilterIcon = ({ on }: { on: boolean }) => (
  <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" className={on ? 'text-set' : undefined}>
    <path d="M3 4h18l-7 8.5V19l-4 2v-8.5z" />
  </svg>
);

const BellIcon = ({ on }: { on: boolean }) => (
  <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" className={on ? 'text-set' : undefined} fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    {!on && <path d="M3 3l18 18" />}
  </svg>
);
