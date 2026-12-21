import { useEffect, useState } from 'react';
import { LEVEL_COPY, SIDE_COPY, TIF_COPY, TRAILING_STOP } from '../../../shared/copy.ts';
import { snapToTick, type TickRule } from '../../../shared/risk.ts';
import { type Account, type WorkingOrder } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { deleteJson, errorText, patchJson } from '../api.ts';
import { formatCount, formatPrice, parseDecimal } from '../format.ts';
import { Section } from '../ui.tsx';
import { CancelOrderDialog } from './CancelOrderDialog.tsx';
import { LineKey } from './PriceField.tsx';
import { t } from '../../../shared/i18n.ts';

type Outcome = { ok: boolean; message: string };
type Change = (call: () => Promise<void>, done: string, after?: () => void) => void;

const orderUrl = (id: string) => `${API.orders}/${encodeURIComponent(id)}`;
const actionClass = 'touch rounded-control border border-rule px-2 py-1 text-2xs hover:border-set disabled:text-muted';

type RowProps = {
  order: WorkingOrder;
  draft: number | undefined;
  tickOf: TickRule;
  busy: boolean;
  onChange: Change;
  onDraft: (id: string, price: number | null) => void;
  onAskCancel: (order: WorkingOrder) => void;
};

function PendingOrder({ order, draft, tickOf, busy, onChange, onDraft, onAskCancel }: RowProps) {
  // The text being typed; the price it names is the draft itself, as a drag on the chart sets it.
  const [typing, setTyping] = useState<string | null>(null);
  const typedPrice = (text: string | null) => {
    const value = text === null ? null : parseDecimal(text);
    return value === null ? null : snapToTick(value, tickOf);
  };
  // Dragged on the chart meanwhile: the line's price wins over the text.
  useEffect(() => {
    setTyping((text) => (text !== null && typedPrice(text) !== draft ? null : text));
  }, [draft]);
  const proposal = draft ?? null;
  const changed = proposal !== null && proposal !== order.price;
  const label = order.role === 'entry' ? SIDE_COPY[order.action === 'BUY' ? 'LONG' : 'SHORT'].label : order.trail ? t(TRAILING_STOP) : LEVEL_COPY[order.role].label;
  const type = (text: string) => {
    setTyping(text);
    const price = typedPrice(text);
    if (price !== null) onDraft(order.id, price);
  };
  const discard = () => {
    setTyping(null);
    onDraft(order.id, null);
  };

  const apply = () => {
    if (!changed) return;
    onChange(
      () => patchJson(orderUrl(order.id), { price: proposal }),
      t('{level} passe à {price}.', { level: LEVEL_COPY[order.role].subject, price: formatPrice(proposal, tickOf) }),
      discard,
    );
  };

  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)_88px_auto] items-center gap-2">
      <LineKey level={order.role} />
      <span className="truncate text-ink-2">
        {label} {formatCount(order.qty)}
        {order.tif && <span className="text-2xs text-muted" title={TIF_COPY[order.tif].title}> · {TIF_COPY[order.tif].tag}</span>}
      </span>
      {order.price === null ? (
        <>
          <span className="text-right text-ink-2" title={t("Au marché : il partira à l'ouverture, au cours d'alors")}>{t('au marché')}</span>
          {order.ownedByDesk ? (
            <button type="button" disabled={busy} title={t('Annule aussi son stop et son objectif')} onClick={() => onAskCancel(order)} className={actionClass}>
                              {t('Annuler')}
            </button>
          ) : (
            <span className="text-2xs text-muted">{t('passé hors du poste (TWS)')}</span>
          )}
        </>
      ) : order.ownedByDesk ? (
        <>
          <input
            aria-label={t('Prix {level}', { level: LEVEL_COPY[order.role].label.toLowerCase() })}
            inputMode="decimal"
            disabled={busy}
            value={typing ?? formatPrice(proposal ?? order.price, tickOf)}
            onChange={(event) => type(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') apply();
              if (event.key === 'Escape') discard();
            }}
            className={`touch w-full rounded-control border bg-field px-2 py-1 text-right tabular-nums focus:border-set focus:outline-none ${
              changed ? 'border-set' : 'border-rule'
            }`}
          />
          {changed ? (
            <span className="flex gap-1">
              <button type="button" disabled={busy} onClick={apply} className={actionClass}>
                {t('Appliquer')}
              </button>
              <button type="button" disabled={busy} onClick={discard} className={actionClass}>
                {t('Rétablir')}
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={busy}
              title={order.role === 'entry' ? t('Annule aussi son stop et son objectif') : undefined}
              onClick={() => onAskCancel(order)}
              className={actionClass}
            >
              {t('Annuler')}
            </button>
          )}
        </>
      ) : (
        <>
          <span className="text-right tabular-nums">{formatPrice(order.price, tickOf)}</span>
          <span className="text-2xs text-muted" title={t("IBKR ne laisse modifier un ordre que depuis l'outil qui l'a passé")}>
            {t('passé hors du poste (TWS)')}
          </span>
        </>
      )}
    </li>
  );
}

type Props = {
  orders: WorkingOrder[];
  // Read by the cancel's question: the position a stop guards, the account it is on.
  account: Account;
  drafts: Readonly<Record<string, number>>;
  tickOf: TickRule;
  onDraft: (id: string, price: number | null) => void;
  // A cancel asked by voice, at its moment: the same question as the button's.
  cancelAsked?: { orderId: string; at: number } | null;
};

// Orders of the stock on screen, from every client; the desk changes only its own. A price typed here or dragged on
// the chart is the order's one draft, applied or put back from here.
// How long a change's outcome stays once the stock has no order left to show it beside.
const OUTCOME_MS = 6_000;

export function PendingOrders({ orders, account, drafts, tickOf, onDraft, cancelAsked = null }: Props) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<WorkingOrder | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useEffect(() => {
    const order = cancelAsked && orders.find((o) => o.id === cancelAsked.orderId);
    if (order) setAsking(order);
  }, [cancelAsked?.at]);
  // The stock's last order cancelled: its outcome stays a moment where the section was, then the section goes.
  useEffect(() => {
    if (orders.length > 0 || !outcome) return;
    const gone = setTimeout(() => setOutcome(null), OUTCOME_MS);
    return () => clearTimeout(gone);
  }, [orders.length, outcome]);
  if (orders.length === 0 && !outcome) return null;

  const change: Change = (call, done, after) => {
    setBusy(true);
    setOutcome(null);
    call()
      .then(
        () => {
          after?.();
          setOutcome({ ok: true, message: done });
        },
        (error: unknown) => setOutcome({ ok: false, message: errorText(error) }),
      )
      .finally(() => setBusy(false));
  };

  return (
    <Section title={t('Ordres en attente')}>
      <ul className="grid gap-1.5">
        {orders.map((order) => (
          <PendingOrder
            key={order.id}
            order={order}
            draft={drafts[order.id]}
            tickOf={tickOf}
            busy={busy}
            onChange={change}
            onDraft={onDraft}
            onAskCancel={setAsking}
          />
        ))}
      </ul>
      <CancelOrderDialog
        order={asking}
        account={account}
        tickOf={tickOf}
        onConfirm={(order) => change(() => deleteJson(orderUrl(order.id)), t('Ordre annulé.'))}
        onClose={() => setAsking(null)}
      />
      {outcome && (
        <p role="status" className={`mt-2 text-2xs ${outcome.ok ? 'text-good-ink' : 'text-critical-ink'}`}>
          {outcome.message}
        </p>
      )}
    </Section>
  );
}
