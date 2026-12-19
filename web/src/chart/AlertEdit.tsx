import { t } from '../../../shared/i18n.ts';
import { useState } from 'react';
import { snapToTick, type TickRule } from '../../../shared/risk.ts';
import { PRICE_ALERT_NOTE_MAX, type PriceAlert } from '../../../shared/schemas.ts';
import { formatPrice, parseDecimal } from '../format.ts';
import { Dialog } from '../ui.tsx';

type Props = {
  alert: PriceAlert | null;
  tickOf: TickRule;
  onSave: (price: number, settings: { note: string; repeat: boolean }) => void;
  onRemove: () => void;
  onClose: () => void;
};

// A price alert, opened by a double click on its line: its price, its note told with it to Hermes, and what a crossing
// does to it (gone, or triggered again at each one); or the alert removed.
export function AlertEdit({ alert, ...props }: Props) {
  return (
    <Dialog open={alert !== null} label={t('Alerte de prix')} onClose={props.onClose} movable className="mt-[18vh] w-[min(400px,calc(100vw-32px))]">
      {alert && <AlertForm key={alert.id} alert={alert} {...props} />}
    </Dialog>
  );
}

function AlertForm({ alert, tickOf, onSave, onRemove, onClose }: Omit<Props, 'alert'> & { alert: PriceAlert }) {
  const [priceText, setPriceText] = useState(formatPrice(alert.price, tickOf));
  const [note, setNote] = useState(alert.note ?? '');
  const [repeat, setRepeat] = useState(alert.repeat);
  const typed = parseDecimal(priceText);
  const price = typed !== null && typed > 0 ? snapToTick(typed, tickOf) : null;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (price === null) return;
        onSave(price, { note, repeat });
        onClose();
      }}
      className="grid gap-4 p-4"
    >
      <h2 className="font-bold">{t('Alerte {symbol}', { symbol: alert.symbol })}</h2>
      <div className="grid gap-1.5">
        <label className="grid grid-cols-[80px_minmax(0,1fr)] items-center gap-2">
          <span className="text-ink-2">{t('Niveau')}</span>
          <input autoFocus inputMode="decimal" value={priceText} onChange={(event) => setPriceText(event.target.value)} className="field px-2 py-1 text-right tabular-nums" />
        </label>
        <label className="grid grid-cols-[80px_minmax(0,1fr)] items-center gap-2">
          <span className="text-ink-2">{t('Message')}</span>
          <input maxLength={PRICE_ALERT_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} placeholder={t('Facultatif')} className="field px-2 py-1" />
        </label>
      </div>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 text-ink-2">{t('Déclenchement')}</legend>
        {[
          { value: false, label: t('Unique') },
          { value: true, label: t('À chaque franchissement') },
        ].map((option) => (
          <label key={option.label} className="flex items-center gap-2">
            <input type="radio" name="repeat" checked={repeat === option.value} onChange={() => setRepeat(option.value)} />
            {option.label}
          </label>
        ))}
        {repeat && <p className="text-2xs text-muted">{t('Intervalle minimal : 15 min.')}</p>}
      </fieldset>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => {
            onRemove();
            onClose();
          }}
          className="btn btn-danger mr-auto"
        >
          {t('Supprimer')}
        </button>
        <button type="button" onClick={onClose} className="btn btn-secondary">
          {t('Annuler')}
        </button>
        <button type="submit" disabled={price === null} className="btn btn-primary">
          {t('Enregistrer')}
        </button>
      </div>
    </form>
  );
}
