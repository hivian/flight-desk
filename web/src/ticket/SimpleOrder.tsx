import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { LEVEL_COPY, MODE_COPY, ORDER_TYPE_COPY, SIDE_COPY } from '../../../shared/copy.ts';
import { fxRate, positionPnl, snapToTick, type TickRule } from '../../../shared/risk.ts';
import { actionOf } from '../../../shared/orders.ts';
import { accountChoice, cryptoTicker, isCryptoSymbol, lotOf, type OrderType, Side, type Account, type Instrument, type LimitConfig, hasExtendedHours, type Tif, type TrailUnit } from '../../../shared/schemas.ts';
import { formatCount, formatPct, formatPrice, formatQty, formatR, NO_VALUE, parseDecimal, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { Dialog, Section, Segmented } from '../ui.tsx';
import { Line, PositionSize } from './ExposureLines.tsx';
import { Confirmation, RECAP_WINDOW, RecapHeader, standInNote } from './OrderRecap.tsx';
import { stepPrice } from './price-step.ts';
import { StepButton } from './StepButton.tsx';
import { usePhone } from '../shell/use-phone.ts';
import { simpleOrderReadiness } from './readiness.ts';
import { SEND_FOOT, SendBar, OutsideRthBox, TifChoice, TrailBox, trailFrom } from './TicketSections.tsx';
import type { OrderSubmission } from './use-order-submission.ts';
import { t } from '../../../shared/text.ts';

// Read when the window draws.
const sideOptions = () => Side.options.map((side) => ({ value: side, label: SIDE_COPY[side].short }));
// Market first: the one an exit most often takes.
const typeOptionsOf = () => (['MKT', 'STP', 'STPLMT', 'LMT'] as const satisfies readonly OrderType[]).map((type) => ({ value: type, label: ORDER_TYPE_COPY[type].label, title: ORDER_TYPE_COPY[type].title }));
// Where a stop limit's limit starts from its stop: half a percent past it, the way the order fills.
const STOP_LIMIT_GAP_PCT = 0.5;
// Where a stop and a target ticked start, from the price the order fills at; dragged on the chart from there.
const LEG_START_PCT: Record<keyof AttachedLegs, number> = { stop: -2, target: 4 };

export type AttachedLegs = { stop: number | null; target: number | null };

type Props = {
  instrument: Instrument;
  account: Account;
  // The limits in force: the day's lock holds an order that opens a position.
  limitConfig: LimitConfig;
  lastPrice: number | null;
  tickOf: TickRule;
  // Bought or sold, as the chart's buttons or this ticket last set it.
  side: Side;
  onSideChange: (side: Side) => void;
  orderType: OrderType;
  onOrderTypeChange: (orderType: OrderType) => void;
  // Its price: the last one at first, then typed here or dragged on its line on the chart.
  price: number | null;
  onPriceChange: (price: number) => void;
  // Its stop and target ticked, on an order that opens a position: legs of IBKR's bracket, working once it fills.
  legs: AttachedLegs;
  onLegChange: (leg: keyof AttachedLegs, price: number | null) => void;
  submission: OrderSubmission;
  onConfirmed: () => void;
  // What holds every order for now, whatever this one is: the page cut from its engine.
  frozen?: string | null;
  // The shares named by voice, at their moment: typed in for the trader to check.
  // None on a new order: the one before goes.
  presetQty?: { qty: number | null; at: number } | null;
  // A stop for the position held, asked for from its line: its price, its kind and its shares, no other option.
  stopAlone?: boolean;
  // The stock's working orders, under it.
  working?: ReactNode;
};

// An order alone, without the trade tool: a stop or a target added to a position afterwards, an exit in part, or an
// entry with its stop and target ticked. No limits but the day's lock on an entry; against a position held, its whole
// quantity by default. Its prices show as dashed lines on the chart, dragged there as well as typed here; at the market
// the order itself has none.
export function SimpleOrder(props: Props) {
  const { instrument, account, limitConfig, lastPrice, tickOf, side, onSideChange, orderType, onOrderTypeChange, price, onPriceChange, legs, onLegChange, submission, onConfirmed, presetQty = null, stopAlone = false, working = null } = props;
  const [typedQty, setTypedQty] = useState<number | null>(presetQty?.qty ?? null);
  // Prepared from elsewhere (by voice, from "Now"): its price and its size in view, on a phone too, where they are
  // under the fold and the price of a stop is left to the trader.
  const figures = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!presetQty) return;
    setTypedQty(presetQty.qty);
    if (presetQty.qty !== null) figures.current?.scrollIntoView({ block: 'center' });
  }, [presetQty?.at]);
  const [amount, setAmount] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [typedLimit, setTypedLimit] = useState<number | null>(null);
  // Eligible outside regular hours: a limit or a stop, with its legs; never at the market, never a cryptocurrency (traded round the clock).
  const [outsideRth, setOutsideRth] = useState(false);
  // An entry until cancelled by default, as before; a stop against the position trailing or not.
  const [tif, setTif] = useState<Tif>('GTC');
  const [trailUnit, setTrailUnit] = useState<TrailUnit | null>(null);
  const phone = usePhone();
  const { mode } = account;
  const choice = accountChoice(account);
  const action = actionOf(side);
  const holding = account.positions.find((p) => p.symbol === instrument.symbol);
  const held = holding?.qty ?? 0;
  const market = orderType === 'MKT';
  // A limit or a stop limit, and its target leg: a plain stop never (triggered in the pre-market, it waits for the open).
  // Only a US stock has extended hours: elsewhere the box is not shown at all.
  const extendedMarket = hasExtendedHours(instrument);
  // Ticked for another order, and out of sight on a stop alone: it does not leave with it.
  const extended = !stopAlone && outsideRth && extendedMarket && (orderType === 'LMT' || orderType === 'STPLMT');
  // A cryptocurrency: in fractions of a coin, bought at the market for an amount, no stop order nor legs (IBKR's rules).
  const crypto = isCryptoSymbol(instrument.symbol);
  const unit = crypto ? (cryptoTicker(instrument.symbol) ?? instrument.symbol) : 'shares';
  const byAmount = crypto && action === 'BUY' && market;
  // Against a position held, its whole quantity by default; bought for an amount, what it is worth at the last price.
  const qty = byAmount ? (amount !== null && lastPrice ? amount / lastPrice : null) : (typedQty ?? (held !== 0 && held > 0 === (action === 'SELL') ? Math.abs(held) : null));
  const priceText = (value: number) => formatPrice(value, tickOf);
  const isStop = (type: OrderType) => type === 'STP' || type === 'STPLMT';
  const typeOptions = typeOptionsOf().filter(({ value }) => (stopAlone ? isStop(value) : !crypto || !isStop(value)));
  // A stop limit's limit: typed, else half a percent past the stop on the side the order fills.
  const stopLimit = orderType === 'STPLMT';
  const limitPrice = stopLimit ? (typedLimit ?? (price === null ? null : snapToTick(price * (1 + ((action === 'SELL' ? -1 : 1) * STOP_LIMIT_GAP_PCT) / 100), tickOf))) : null;
  const { closes, stop, target, ...readiness } = simpleOrderReadiness({ symbol: instrument.symbol, account, action, orderType, price, limitPrice, qty, lot: lotOf(instrument), cashQty: byAmount ? amount : null, legs, lastPrice, limitConfig });
  // More than the position holds is no stop for it: the rest would open one the other way.
  const beyond = stopAlone && !closes && qty !== null ? t('Your position is only {held} {unit}.', { held: formatQty(Math.abs(held)), unit }) : null;
  const blocker = props.frozen ?? beyond ?? readiness.blocker;
  // The time in force is an entry's to choose: an exit stays until cancelled, one at the market goes for the day.
  const offersTif = !closes && !market && !crypto;
  // A stop on the position held may trail, at its distance from the last price now.
  const trailable = !stopAlone && closes && orderType === 'STP';
  const trail = trailable && trailUnit !== null && price !== null && lastPrice !== null ? trailFrom(lastPrice, price, trailUnit, tickOf) : null;
  const typeWord = trail ? 'trailing stop' : ORDER_TYPE_COPY[orderType].word;
  // The price it fills at, the last one at the market: what its stop and target stand from.
  const fillsAt = market ? lastPrice : price;
  const sign = side === 'LONG' ? 1 : -1;
  const tickLeg = (leg: keyof AttachedLegs, ticked: boolean) =>
    onLegChange(leg, ticked && fillsAt !== null ? snapToTick(fillsAt * (1 + (sign * LEG_START_PCT[leg]) / 100), tickOf) : null);
  // What a stop or a target ticked commits, in the account's currency, from the price the order fills at.
  const fx = fxRate(account.fxToBase, instrument.currency);
  const amountAt = (level: number | null) => (level === null || fillsAt === null || qty === null ? null : qty * Math.abs(level - fillsAt) * fx);
  const lossAtStop = amountAt(stop);
  // What the order buys or sells, at the price it fills at, in the account's currency.
  const position = qty === null || fillsAt === null || !(fx > 0) ? null : qty * fillsAt * fx;
  const gainAtTarget = amountAt(target);
  const money = (value: number) => <Money value={value} currency={account.baseCurrency} />;
  // An exit sells or buys back; "short" is for an order that opens a short.
  const verb = closes ? (side === 'LONG' ? 'Buy' : 'Sell') : SIDE_COPY[side].verb;
  const label = byAmount
    ? `${verb} ${instrument.symbol} ${ORDER_TYPE_COPY[orderType].word}${amount === null ? '' : ` ${t('for {amount} {currency}', { amount: formatCount(amount), currency: instrument.currency })}`}`
    : `${verb} ${qty === null ? '' : `${formatQty(qty)} `}${instrument.symbol} ${typeWord}${market || price === null ? '' : ` ${t('at {price}', { price: priceText(price) })}`}${stopLimit && limitPrice !== null ? `, ${t('limit {limit}', { limit: priceText(limitPrice) })}` : ''}`;
  // Past the position, the rest opens one the other way.
  const effect =
    qty !== null && closes
      ? t('Closes {qty} of your {held} {unit}.', { qty: formatQty(qty), held: formatQty(Math.abs(held)), unit })
      : crypto
        ? 'Opens a position without a stop: IBKR does not take stops on crypto.'
        : stop !== null
          ? target === null
            ? t('Opens a position, stop at {stop}.', { stop: priceText(stop) })
            : t('Opens a position, stop at {stop}, target at {target}.', { stop: priceText(stop), target: priceText(target) })
          : target === null
            ? 'Opens a position without an attached stop.'
            : t('Opens a position without an attached stop, target at {target}.', { target: priceText(target) });
  // The effect is said once: over the send button when the order can go, under the fields while it cannot. Without a
  // stop it stays under the fields, in the warning's colour.
  const bare = !stopAlone && !closes && stop === null;
  // What the shares of a stop alone lose or keep, sold at its price: not a number while what they cost is unknown.
  const atStop = holding && price !== null && qty !== null ? positionPnl({ ...holding, qty: Math.sign(held) * qty }, price, account.fxToBase).amount : Number.NaN;

  async function send() {
    if ((!market && price === null) || qty === null) return;
    setReviewing(false);
    onConfirmed();
    const done = await submission.send({ kind: 'simple', mode, symbol: instrument.symbol, action, orderType, price: market ? null : price, qty, cashQty: byAmount ? amount : null, stop, target, outsideRth: extended, limitPrice, ...(offersTif ? { tif } : {}), ...(trail ? { trail } : {}) });
    if (!done) return;
    setTypedQty(null);
    setAmount(null);
    // Left ticked, they would leave with the next order at prices of this one.
    onLegChange('stop', null);
    onLegChange('target', null);
  }

  const typeChoice = <Segmented label="Order type" options={typeOptions} value={orderType} onChange={onOrderTypeChange} size="sm" />;

  return (
    <>
      {/* A stop alone is shorter than its window: the send button's line is the only one under it. */}
      <fieldset disabled={submission.busy} className={`contents ${stopAlone ? '[&>section]:border-b-0' : ''}`}>
        <Section title={stopAlone ? null : 'Single order'}>
          {!stopAlone && (
            <div className="grid gap-2">
              <Segmented label="Side" options={sideOptions()} value={side} onChange={onSideChange} />
              {typeChoice}
              {offersTif && <TifChoice value={tif} onChange={setTif} />}
              {extendedMarket && <OutsideRthBox checked={outsideRth} market={market || orderType === 'STP'} onChange={setOutsideRth} />}
              {trailable && <TrailBox unit={trailUnit} trail={trail} tickOf={tickOf} onChange={setTrailUnit} />}
            </div>
          )}
          <div ref={figures} className={`grid gap-1.5 ${stopAlone ? '' : 'mt-3'}`}>
            {!market && (
              <NumberField label="Price" value={price === null ? '' : priceText(price)} onStep={price === null ? undefined : (direction) => onPriceChange(stepPrice(price, direction, tickOf))} onCommit={(text) => {
                const parsed = parseDecimal(text);
                if (parsed !== null) onPriceChange(snapToTick(parsed, tickOf));
              }} />
            )}
            {/* Over the limit it brings: it stays under the finger. */}
            {stopAlone && typeChoice}
            {stopLimit && (
              <NumberField label="Limit" value={limitPrice === null ? '' : priceText(limitPrice)} onStep={limitPrice === null ? undefined : (direction) => setTypedLimit(stepPrice(limitPrice, direction, tickOf))} onCommit={(text) => {
                const parsed = parseDecimal(text);
                setTypedLimit(parsed === null ? null : snapToTick(parsed, tickOf));
              }} />
            )}
            {byAmount ? (
              <NumberField label={t('Amount ({currency})', { currency: instrument.currency })} value={amount === null ? '' : formatCount(amount)} onCommit={(text) => setAmount(parseDecimal(text))} />
            ) : (
              <NumberField label={crypto ? 'Quantity' : 'Shares'} value={qty === null ? '' : formatQty(qty)} onCommit={(text) => {
                const parsed = parseDecimal(text);
                setTypedQty(parsed !== null && (crypto || Number.isInteger(parsed)) ? parsed : null);
              }} />
            )}
            {byAmount && qty !== null && <p className="text-right text-2xs text-ink-2">{t('≈ {qty} {unit} at the last price', { qty: formatQty(Math.round(qty * 1e8) / 1e8), unit })}</p>}
          </div>
          {!closes && !crypto && !stopAlone && (
            <div className="mt-3 grid gap-1.5">
              {(['stop', 'target'] as const).map((leg) => {
                const level = legs[leg];
                return (
                  <div key={leg} className="grid gap-1.5">
                    <label className="flex items-center gap-2 text-ink-2">
                      <input type="checkbox" checked={legs[leg] !== null} disabled={fillsAt === null} onChange={(event) => tickLeg(leg, event.target.checked)} className="accent-[var(--color-set)]" />
                      {LEVEL_COPY[leg].label}
                    </label>
                    {level !== null && (
                      <NumberField label={t('{level} price', { level: LEVEL_COPY[leg].label.toLowerCase() })} value={priceText(level)} onStep={(direction) => onLegChange(leg, stepPrice(level, direction, tickOf))} onCommit={(text) => {
                        const parsed = parseDecimal(text);
                        if (parsed !== null) onLegChange(leg, snapToTick(parsed, tickOf));
                      }} />
                    )}
                  </div>
                );
              })}
              {(lossAtStop !== null || gainAtTarget !== null) && (
                <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
                  {lossAtStop !== null && <Line label="Risk at stop" value={money(lossAtStop)} hint={t('({pct} of equity)', { pct: formatPct((lossAtStop / account.nav) * 100, 2) })} />}
                  {gainAtTarget !== null && (
                    <Line label="Reward at target" value={money(gainAtTarget)} hint={lossAtStop !== null && lossAtStop > 0 ? `(${formatR(gainAtTarget / lossAtStop)})` : ''} />
                  )}
                </dl>
              )}
            </div>
          )}
          {position !== null && !stopAlone && (
            <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
              <PositionSize notional={position} pct={(position / account.nav) * 100} currency={account.baseCurrency} local={{ currency: instrument.currency, fxToBase: fx }} />
            </dl>
          )}
          {!stopAlone && (bare || blocker !== null) && <p className={`mt-3 text-2xs ${bare ? 'text-warning' : 'text-ink-2'}`}>{effect}</p>}
        </Section>
      </fieldset>
      {working}
      <div className={SEND_FOOT}>
        <SendBar
          blocker={blocker}
          // A stop alone: its button says the order already, the line over it what it costs.
          ready={
            stopAlone
              ? Number.isFinite(atStop) && (
                  <>
                    {atStop < 0 ? 'Loss at stop:' : 'Gain at stop:'} <span className={signClass(atStop)}>{money(Math.abs(atStop))}</span>
                  </>
                )
              : `${bare ? '' : `${effect} `}${MODE_COPY[choice].account}.`
          }
          label={label}
          mode={mode}
          submission={submission}
          // An exit, a stop or a target against the position held leaves at the click: the summary is for what opens one,
          // and for all of them on the account standing in for the live one, whose position stays as it is.
          onReview={() => (closes && !account.standIn ? void send() : setReviewing(true))}
          slide={phone && (closes || stopAlone) && !account.standIn}
        />
        <Dialog open={reviewing && blocker === null && !submission.busy} label="Order confirmation" onClose={() => setReviewing(false)} className={RECAP_WINDOW}>
          <Confirmation mode={choice} note={standInNote(account)} onConfirm={() => void send()} onBack={() => setReviewing(false)}>
            <RecapHeader mode={choice} headline={label}>
              {extended && <p>Also fills outside regular hours (overnight, pre-market and after-hours).</p>}
              {market
                ? crypto
                  ? t('At market, around {price}, filled at once or cancelled.', { price: lastPrice === null ? NO_VALUE : priceText(lastPrice) })
                  : t('At market, around {price}, good for the day.', { price: lastPrice === null ? NO_VALUE : priceText(lastPrice) })
                : crypto && action === 'BUY'
                  ? 'Crypto limit buy: filled at once at this price or better, otherwise cancelled. IBKR does not keep it waiting.'
                  : offersTif && tif === 'DAY'
                    ? 'Single order, good for the day.'
                    : 'Single order, good till cancelled.'}{' '}
              {effect}
            </RecapHeader>
          </Confirmation>
        </Dialog>
      </div>
    </>
  );
}

// A figure taken as it is typed: the send button reads it at once, a first click on it is never lost to a field not
// left yet. Leaving the field shows it as the ticket took it; Escape puts back the one before.
function NumberField({ label, value, onCommit, onStep }: { label: string; value: string; onCommit: (text: string) => void; onStep?: (direction: 1 | -1) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const before = useRef(value);
  const id = useId();
  return (
    <div className={`grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2 ${onStep ? 'max-desk:grid-cols-[64px_44px_minmax(0,1fr)_44px]' : ''}`}>
      <label htmlFor={id} className="text-ink-2">
        {label}
      </label>
      {onStep && <StepButton label={label} direction={-1} onStep={onStep} />}
      <input
        id={id}
        inputMode="decimal"
        value={draft ?? value}
        onFocus={() => (before.current = value)}
        onChange={(event) => {
          setDraft(event.target.value);
          onCommit(event.target.value);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            setDraft(null);
          }
          if (event.key === 'Escape') {
            onCommit(before.current);
            setDraft(null);
          }
        }}
        className="w-full field px-2 py-1 text-right tabular-nums"
      />
      {onStep && <StepButton label={label} direction={1} onStep={onStep} />}
    </div>
  );
}
