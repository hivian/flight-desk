import { t } from '../../../shared/i18n.ts';
import { useState } from 'react';
import { snapToTick, type TickRule } from '../../../shared/risk.ts';
import { CLOSE_UNIT_COPY } from '../../../shared/copy.ts';
import { CLOSE_UNITS, CloseUnit, PRICE_ALERT_NOTE_MAX, type PriceAlert } from '../../../shared/schemas.ts';
import { formatPrice, parseDecimal } from '../format.ts';
import { Dialog } from '../ui.tsx';
import type { AlertSettings } from '../use-price-alerts.ts';

type Props = {
  alert: PriceAlert | null;
  tickOf: TickRule;
  onSave: (price: number, settings: AlertSettings) => void;
  onRemove: () => void;
  onClose: () => void;
};

// A price alert, opened by a double click on its line: its price, its note told with it to Hermes, what reaches it (a
// touch, or a bar of a unit closing beyond it), and what a crossing does to it (gone, or triggered again at each one);
// or the alert removed.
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
  const [closeUnit, setCloseUnit] = useState(alert.closeUnit);
  const typed = parseDecimal(priceText);
  const price = typed !== null && typed > 0 ? snapToTick(typed, tickOf) : null;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (price === null) return;
        onSave(price, { note, repeat, closeUnit });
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
        <label className="grid grid-cols-[80px_minmax(0,1fr)] items-center gap-2">
          <span className="text-ink-2">{t('Condition')}</span>
          <select value={closeUnit ?? ''} onChange={(event) => setCloseUnit(CloseUnit.safeParse(event.target.value).data ?? null)} className="field px-2 py-1">
            <option value="">{t('Au franchissement')}</option>
            {CLOSE_UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {t('À la clôture {unit}', { unit: CLOSE_UNIT_COPY[unit] })}
              </option>
            ))}
          </select>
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
        {repeat && closeUnit === null && <p className="text-2xs text-muted">{t('Au plus une fois toutes les 15 min.')}</p>}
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
