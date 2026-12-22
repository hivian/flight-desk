import { useEffect, useState, type ReactNode } from 'react';
import { LIMIT_COPY, MODE_COPY, ORDER_TYPE_COPY, TIF_COPY, TRAILING_STOP } from '../../../shared/copy.ts';
import { distancePct, type Exposure, type Plan, type TickRule } from '../../../shared/risk.ts';
import type { AccountChoice, ListingCurrency, LimitKind, OrderType, Tif, Trail } from '../../../shared/schemas.ts';
import { formatPct, trailText } from '../format.ts';
import { Dialog } from '../ui.tsx';
import { usePhone } from '../shell/use-phone.ts';
import { ExposureLines, Line, type LocalCurrency } from './ExposureLines.tsx';
import { SlideToSend } from './SlideToSend.tsx';
import { orderHeadline } from './TicketSections.tsx';
import { t } from '../../../shared/i18n.ts';

// A double click on the send button opens the summary: the confirmation ignores clicks this soon after it. With real
// money it waits longer, long enough to read the loss line.
const CONFIRM_DELAY_MS: Record<AccountChoice, number> = { paper: 600, live: 2000, sim: 600 };
const TICK_MS = 100;
// The summary's window: near the top on the desk, a sheet at the foot of a phone's screen, what sends under the thumb.
export const RECAP_WINDOW = 'mt-[8vh] w-[min(520px,calc(100vw-32px))] max-desk:mt-auto max-desk:mb-0 max-desk:rounded-b-none! max-desk:w-full max-desk:max-w-none max-desk:pb-[env(safe-area-inset-bottom,0px)]';

type Props = {
  open: boolean;
  symbol: string;
  plan: Plan;
  outsideRth?: boolean;
  // The entry's time in force, none at the market; the stop's trailing distance, none for a plain stop.
  tif?: Tif | null;
  trail?: Trail | null;
  tickOf?: TickRule;
  orderType: OrderType;
  exposure: Exposure;
  mode: AccountChoice;
  currency: ListingCurrency;
  local?: LocalCurrency;
  breached: LimitKind[];
  priceText: (price: number) => string;
  onConfirm: () => void;
  onBack: () => void;
};

// The last look before the order leaves: everything it commits, in one place, and nothing sent without a click here.
export function OrderRecap(props: Props) {
  return (
    <Dialog open={props.open} label={t("Confirmation de l'ordre")} onClose={props.onBack} className={RECAP_WINDOW}>
      <Recap {...props} />
    </Dialog>
  );
}

// The bracket as it will leave: its prices, what it risks, the limits it goes past.
function Recap({ symbol, plan, orderType, exposure, mode, currency, local, breached, outsideRth, tif, trail, tickOf, priceText, onConfirm, onBack }: Props) {
  return (
    <Confirmation mode={mode} onConfirm={onConfirm} onBack={onBack}>
      <RecapHeader mode={mode} headline={orderHeadline(plan.side, exposure.qty, symbol)}>
        {orderType === 'MKT'
          ? t('Ordre au marché, autour de {price}, avec son stop et son objectif.', { price: priceText(plan.entry) })
          : t('Ordre {type} à {price}, avec son stop et son objectif.', { type: ORDER_TYPE_COPY[orderType].word, price: priceText(plan.entry) })}
      </RecapHeader>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Line label={t('Stop')} value={priceText(plan.stop)} hint={`(${formatPct(distancePct(plan, 'stop'), 1, true)})`} />
        {trail && tickOf && <Line label={t(TRAILING_STOP)} value={trailText(trail, tickOf)} hint={t('(du cours, depuis le stop)')} />}
        <Line label={t('Objectif')} value={priceText(plan.target)} hint={`(${formatPct(distancePct(plan, 'target'), 1, true)})`} />
        <ExposureLines exposure={exposure} currency={currency} local={local} strongLoss />
        {tif && <Line label={t('Validité')} value={TIF_COPY[tif].label} hint={t('(l’entrée ; le stop et l’objectif restent jusqu’à annulation)')} />}
        {outsideRth && <Line label={t('Heures')} value={t('aussi hors séance')} hint={t('(l’entrée limite et l’objectif ; le stop reste en séance)')} />}
      </dl>

      {breached.length > 0 && (
        <div className="text-2xs text-warning">
          <p>{t('Avertissement, limites dépassées :')}</p>
          <ul className="list-inside list-disc">
            {breached.map((kind) => (
              <li key={kind}>{LIMIT_COPY[kind]}</li>
            ))}
          </ul>
        </div>
      )}
    </Confirmation>
  );
}

// The head of a confirmation: the account, the order in a few words, what it does.
export function RecapHeader({ mode, headline, children }: { mode: AccountChoice; headline: string; children: ReactNode }) {
  return (
    <header className="grid gap-1">
      <span className="text-2xs text-muted">{MODE_COPY[mode].account}</span>
      <h2 className="text-figure font-bold text-ink">{headline}</h2>
      <p className="text-ink-2">{children}</p>
    </header>
  );
}

// The frame of every confirmation before an order leaves: the real account said loud, the confirm button held a moment
// after the opening, the way back. Mounted while its dialog is open: the delay counts from the opening.
export function Confirmation({ mode, onConfirm, onBack, children }: { mode: AccountChoice; onConfirm: () => void; onBack: () => void; children: ReactNode }) {
  const [openedAt] = useState(() => Date.now());
  const [waitMs, setWaitMs] = useState(CONFIRM_DELAY_MS[mode]);
  useEffect(() => {
    const timer = setInterval(() => {
      const left = Math.max(0, CONFIRM_DELAY_MS[mode] - (Date.now() - openedAt));
      setWaitMs(left);
      if (left === 0) clearInterval(timer);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [mode, openedAt]);
  const live = mode === 'live';
  const phone = usePhone();
  const confirm = waitMs > 0 ? t("Confirmer l'envoi ({seconds} s)", { seconds: Math.ceil(waitMs / 1000) }) : t("Confirmer l'envoi");
  return (
    <div className={`grid gap-4 p-5 ${live ? 'border-t-4 border-critical' : ''}`}>
      {live && (
        <p role="alert" className="rounded-control bg-critical px-3 py-1.5 text-center font-bold text-on-critical">
          {t('Compte réel : cet ordre engage ton argent')}
        </p>
      )}
      {children}
      <div className="grid gap-2">
        {phone ? (
          <SlideToSend waiting={waitMs > 0 ? confirm : null} disabled={waitMs > 0} danger={live} onSend={onConfirm} />
        ) : (
          <button type="button" disabled={waitMs > 0} onClick={onConfirm} className={`btn w-full py-2 ${live ? 'btn-danger' : 'btn-primary'}`}>
            {confirm}
          </button>
        )}
        <button type="button" onClick={onBack} className="btn btn-secondary w-full py-2">
          {t('Revenir au ticket')}
        </button>
      </div>
    </div>
  );
}
