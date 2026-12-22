import { useEffect, useState } from 'react';
import { STREAM_EVENT } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import type { FillEvent, PriceAlert } from '../../../shared/schemas.ts';
import { errorText, listen } from '../api.ts';
import { fillNotice, type FootNotice } from '../../../shared/notices.ts';

const SHOWN_MS = 8_000;

// What is told a moment at the foot of the screen: an order placed, each fill the engine reads, a refusal; gone on its
// own after a few seconds. A price alert reached shows in the alerts' stack (AlertStack) and leaves the chart
// (`reloadAlerts`).
export function useFootNotice(reloadAlerts: () => unknown) {
  const [footNotice, setFootNotice] = useState<FootNotice | null>(null);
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
    const gone = setTimeout(() => setFootNotice(null), SHOWN_MS);
    return () => clearTimeout(gone);
  }, [footNotice]);
  const alertRefused = (failure: unknown) => setFootNotice({ text: t('Alerte non enregistrée : {error}', { error: errorText(failure) }), tone: 'critical' });
  return { footNotice, setFootNotice, alertRefused };
}
