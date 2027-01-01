import { useEffect, useState, type ReactNode } from 'react';
import { LIMIT_COPY, MODE_COPY, ORDER_TYPE_COPY, TIF_COPY, TRAILING_STOP } from '../../../shared/copy.ts';
import { distancePct, type Exposure, type Plan, type TickRule } from '../../../shared/risk.ts';
import { accountChoice, type Account, type AccountChoice, type ListingCurrency, type LimitKind, type OrderType, type Tif, type Trail } from '../../../shared/schemas.ts';
import { formatPct, trailText } from '../format.ts';
import { Dialog } from '../ui.tsx';
import { usePhone } from '../shell/use-phone.ts';
import { ExposureLines, Line, type LocalCurrency } from './ExposureLines.tsx';
import { SlideToSend } from './SlideToSend.tsx';
import { orderHeadline } from './TicketSections.tsx';
import { t } from '../../../shared/text.ts';

// A double click on the send button opens the summary: the confirmation ignores clicks this soon after it. With real
// money it waits longer, long enough to read the loss line.
const CONFIRM_DELAY_MS: Record<AccountChoice, number> = { paper: 600, live: 2000, sim: 600 };
const TICK_MS = 100;
// The summary's window: near the top on the desk.
export const RECAP_WINDOW = 'mt-[8vh] w-[min(520px,calc(100vw-32px))]';
// On the account standing in for the live one cut off, said before every order: an exit there closes nothing at IBKR.
export const standInNote = (account: Account | null) =>
  account?.standIn ? t('{account}: your real position does not change.', { account: MODE_COPY[accountChoice(account)].account }) : null;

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
  note: string | null;
  priceText: (price: number) => string;
  onConfirm: () => void;
  onBack: () => void;
};

// The last look before the order leaves: everything it commits, in one place, and nothing sent without a click here.
export function OrderRecap(props: Props) {
  return (
    <Dialog open={props.open} label="Order confirmation" onClose={props.onBack} className={RECAP_WINDOW}>
      <Recap {...props} />
    </Dialog>
  );
}

// The bracket as it will leave: its prices, what it risks, the limits it goes past.
function Recap({ symbol, plan, orderType, exposure, mode, currency, local, breached, note, outsideRth, tif, trail, tickOf, priceText, onConfirm, onBack }: Props) {
  return (
    <Confirmation mode={mode} note={note} onConfirm={onConfirm} onBack={onBack}>
      <RecapHeader mode={mode} headline={orderHeadline(plan.side, exposure.qty, symbol)}>
        {orderType === 'MKT'
          ? t('Market order, around {price}, with its stop and target.', { price: priceText(plan.entry) })
          : t('{type} order at {price}, with its stop and target.', { type: ORDER_TYPE_COPY[orderType].word, price: priceText(plan.entry) })}
      </RecapHeader>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <Line label="Stop" value={priceText(plan.stop)} hint={`(${formatPct(distancePct(plan, 'stop'), 1, true)})`} />
        {trail && tickOf && <Line label={TRAILING_STOP} value={trailText(trail, tickOf)} hint="(from the price, starting at the stop)" />}
        <Line label="Target" value={priceText(plan.target)} hint={`(${formatPct(distancePct(plan, 'target'), 1, true)})`} />
        <ExposureLines exposure={exposure} currency={currency} local={local} strongLoss />
        {tif && <Line label="Time in force" value={TIF_COPY[tif].label} hint="(the entry; the stop and the target stay until cancelled)" />}
        {outsideRth && <Line label="Hours" value="outside regular hours too" hint="(the limit entry and the target; the stop stays in regular hours)" />}
      </dl>

      {breached.length > 0 && (
        <div className="text-2xs text-warning">
          <p>Warning, limits exceeded:</p>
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
export function Confirmation({ mode, note, onConfirm, onBack, children }: { mode: AccountChoice; note?: string | null; onConfirm: () => void; onBack: () => void; children: ReactNode }) {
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
  const confirm = waitMs > 0 ? t('Confirm ({seconds} s)', { seconds: Math.ceil(waitMs / 1000) }) : 'Confirm and send';
  return (
    <div className={`grid gap-4 p-5 ${live ? 'border-t-4 border-critical' : ''}`}>
      {live && (
        <p role="alert" className="rounded-control bg-critical px-3 py-1.5 text-center font-bold text-on-critical">
          Live account: this order commits your money
        </p>
      )}
      {children}
      {note && <p className="text-warning">{note}</p>}
      <div className="grid gap-2">
        {phone ? (
          <SlideToSend waiting={waitMs > 0 ? confirm : null} disabled={waitMs > 0} danger={live} onSend={onConfirm} />
        ) : (
          <button type="button" disabled={waitMs > 0} onClick={onConfirm} className={`btn w-full py-2 ${live ? 'btn-danger' : 'btn-primary'}`}>
            {confirm}
          </button>
        )}
        <button type="button" onClick={onBack} className="btn btn-secondary w-full py-2">
          Back to the ticket
        </button>
      </div>
    </div>
  );
}
