import { useEffect, useRef, useState } from 'react';
import { STREAM_EVENT } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { FillEvent, PriceAlert } from '../../../shared/schemas.ts';
import { errorText, listen } from '../api.ts';
import { fillNotice, type FootNotice } from '../../../shared/notices.ts';

const SHOWN_MS = 8_000;

// What the trader does first, back in front of this screen.
const BACK = ['pointermove', 'pointerdown', 'keydown'] as const;

// A notice for the page about to load again, told once it is back.
const KEPT = 'flight-desk:notice';
export function keepNotice(notice: FootNotice): void {
  try {
    sessionStorage.setItem(KEPT, JSON.stringify(notice));
  } catch {
    // Blocked storage: the page comes back without it.
  }
}
function keptNotice(): FootNotice | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as FootNotice | null;
  } catch {
    return null;
  }
}

// What is told a moment at the foot of the screen: an order placed, each fill the engine reads, a refusal; gone on its
// own after a few seconds. A price alert reached shows in the alerts' stack (AlertStack) and leaves the chart
// (`reloadAlerts`).
export function useFootNotice(reloadAlerts: () => unknown) {
  const [footNotice, setFootNotice] = useState(keptNotice);
  // The one kept: the account was changed on another device, where the trader still is.
  const kept = useRef(footNotice);
  useEffect(() => {
    try {
      sessionStorage.removeItem(KEPT);
    } catch {
      // Nothing was kept.
    }
  }, []);
  useEffect(() => listen<FillEvent>(STREAM_EVENT.fill, (fill) => setFootNotice(fillNotice(fill))), []);
  // An alert Hermes posed or took off, by voice: the lines on the chart follow.
  useEffect(() => listen<{ symbol: string }>(STREAM_EVENT.priceAlerts, () => void reloadAlerts()), [reloadAlerts]);
  useEffect(
    () =>
      listen<PriceAlert>(STREAM_EVENT.priceAlert, () => {
        void reloadAlerts();
      }),
    [reloadAlerts],
  );
  useEffect(() => {
    if (!footNotice) return;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const leave = () => void (gone ??= setTimeout(() => setFootNotice(null), SHOWN_MS));
    if (footNotice === kept.current) for (const sign of BACK) window.addEventListener(sign, leave);
    else leave();
    return () => {
      clearTimeout(gone);
      for (const sign of BACK) window.removeEventListener(sign, leave);
    };
  }, [footNotice]);
  const alertRefused = (failure: unknown) => setFootNotice({ text: t('Alert not saved: {error}', { error: errorText(failure) }), tone: 'critical' });
  return { footNotice, setFootNotice, alertRefused };
}
