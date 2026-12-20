import { useEffect, useMemo, useState } from 'react';
import type { ListingCurrency, TradeSummary } from '../../../shared/schemas.ts';
import { copyImage, downloadImage } from '../chart/snapshot.ts';
import { Dialog } from '../ui.tsx';
import { cardFigures, cardName, drawCard, type CardOptions } from './trade-card.ts';
import { t } from '../../../shared/i18n.ts';

// A closed trade's picture, seen before it is kept: the result's amount shown or not (it says the size of the account),
// the R shown or not, then saved as a PNG or copied to paste in a message.
export function TradeCardDialog({ trade, currency, onClose }: { trade: TradeSummary | null; currency: ListingCurrency; onClose: () => void }) {
  const [options, setOptions] = useState<CardOptions>({ amount: false, r: true });
  const [card, setCard] = useState<{ blob: Blob; url: string } | null>(null);
  const [told, setTold] = useState<string | null>(null);
  // Redrawn after a box is ticked: saved or copied only once the preview shows what will go.
  const [drawing, setDrawing] = useState(false);
  const figures = useMemo(() => (trade ? cardFigures(trade, currency, options) : null), [trade, currency, options]);

  useEffect(() => {
    setTold(null);
    if (!figures) return setCard(null);
    let gone = false;
    let url: string | null = null;
    setDrawing(true);
    void drawCard(figures).then((blob) => {
      if (gone) return;
      setDrawing(false);
      if (!blob) return;
      url = URL.createObjectURL(blob);
      setCard({ blob, url });
    });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [figures]);

  const check = (key: keyof CardOptions, label: string, disabled: boolean) => (
    <label className={`flex items-center gap-2 ${disabled ? 'text-muted' : 'text-ink-2'}`}>
      <input type="checkbox" checked={options[key] && !disabled} disabled={disabled} onChange={(event) => setOptions((current) => ({ ...current, [key]: event.target.checked }))} className="accent-set" />
      {label}
    </label>
  );

  return (
    <Dialog open={trade !== null} label={t('Image du trade')} onClose={onClose} className="mt-[8vh] w-[min(760px,calc(100vw-32px))]">
      {trade && (
        <div className="grid gap-4 p-4">
          <h2 className="font-bold">{t('Image du trade {symbol}', { symbol: trade.symbol })}</h2>
          <div className="aspect-[16/9] overflow-hidden rounded-control border border-rule bg-night">
            {card ? <img src={card.url} alt={t('Aperçu de l’image du trade {symbol}', { symbol: trade.symbol })} className="block h-full w-full" /> : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {check('amount', t('Montrer le résultat en {currency}', { currency }), trade.pnl === null)}
            {check('r', t('Montrer le R'), trade.r === null)}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {told && <span className="mr-auto text-2xs text-ink-2">{told}</span>}
            <button type="button" onClick={onClose} className="btn btn-secondary">
              {t('Fermer')}
            </button>
            <button
              type="button"
              disabled={!card || drawing}
              onClick={() =>
                card &&
                copyImage(card.blob).then(
                  () => setTold(t('Image copiée : colle-la dans un message.')),
                  () => setTold(t('Copie refusée par le navigateur : enregistre-la plutôt.')),
                )
              }
              className="btn btn-secondary"
            >
              {t('Copier')}
            </button>
            <button type="button" disabled={!card || drawing} onClick={() => card && downloadImage(card.blob, cardName(trade))} className="btn btn-primary">
              {t('Enregistrer')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
