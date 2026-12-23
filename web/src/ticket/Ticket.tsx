import { useEffect, useMemo, useState } from 'react';
import { chartOnlyMessage, MODE_COPY, ORDER_TYPE_COPY } from '../../../shared/copy.ts';
import { DEFAULT_RISK_PCT, tickRule, unsized, type Exposure, type Plan, type Sizing } from '../../../shared/risk.ts';
import { accountChoice, chartOnly, isCryptoSymbol, type Account, type Company, type Instrument, type LimitConfig, type LimitKind, type OrderType, type Side , type TradeSummary, hasExtendedHours, type Tif, type Trail, type TrailUnit } from '../../../shared/schemas.ts';
import { EARNINGS_SHOWN_WITHIN_DAYS, nextEarnings } from '../chart/company.ts';
import { formatCount, formatMoney, formatPrice } from '../format.ts';
import { Section } from '../ui.tsx';
import { OrderRecap } from './OrderRecap.tsx';
import { PendingOrders } from './PendingOrders.tsx';
import { orderReadiness } from './readiness.ts';
import { SimpleOrder, type AttachedLegs } from './SimpleOrder.tsx';
import { LimitsSection, orderHeadline, PlanSection, RulesReminder, SEND_FOOT, SendBar, SetupChoice, SizeSection, trailFrom } from './TicketSections.tsx';
import type { OrderSubmission } from './use-order-submission.ts';
import { t } from '../../../shared/i18n.ts';
import { tradeCautions } from '../../../shared/behaviour.ts';

// The order as its summary shows it. tif: none for an entry at the market, which goes for the day.
type Review = { plan: Plan; orderType: OrderType; exposure: Exposure; breached: LimitKind[]; outsideRth: boolean; tif: Tif | null; trail: Trail | null };
// A decision's texts, as the engine takes them.
const DECISION_MIN = 3;
const DECISION_MAX = 2000;

type Props = {
  instrument: Instrument;
  company: Company | null;
  lastPrice: number | null;
  account: Account | null;
  // What holds every order for now: the page cut from its engine, its figures those of before.
  frozen: string | null;
  sizing: Sizing | null;
  limitConfig: LimitConfig;
  plan: Plan | null;
  // The reading behind the plan, when it came from an analysis: written with the order.
  decision: { thesis: string; invalidation: string } | null;
  // The account's trades, for the cautions the trader's own record gives.
  trades: TradeSummary[] | null;
  submission: OrderSubmission;
  orderDrafts: Readonly<Record<string, number>>;
  onOrderDraft: (orderId: string, price: number | null) => void;
  onRiskPctChange: (riskPct: number) => void;
  onSharesChange: (shares: number) => void;
  onPlanChange: (plan: Plan) => void;
  planShown: boolean;
  onPlanShown: (shown: boolean) => void;
  // The side of the order alone, as the chart's buttons set it.
  side: Side;
  onTicketSide: (side: Side) => void;
  // An order confirmed in its summary: the windows close, the outcome is told outside them.
  onConfirmed: () => void;
  orderType: OrderType;
  onOrderTypeChange: (orderType: OrderType) => void;
  // Its price, typed or dragged on the chart; the last one before.
  price: number | null;
  onPriceChange: (price: number) => void;
  // Its stop and target ticked, set in the ticket or dragged on the chart.
  legs: AttachedLegs;
  onLegChange: (leg: keyof AttachedLegs, price: number | null) => void;
  onSideChange: (side: Side) => void;
  // The plan's order type, shared with the chart's box.
  planOrderType: OrderType;
  onPlanOrderTypeChange: (orderType: OrderType) => void;
  // Asked by voice through Hermes, each at its moment: the order alone's shares, a working order's cancel to confirm.
  presetQty?: { qty: number | null; at: number } | null;
  // The rest of the order set by what opened the window (a stop for a position): its price first, the rest under it.
  priceFirst?: boolean;
  cancelAsked?: { orderId: string; at: number } | null;
};

// The order of the stock on screen, from its plan to its sending: plan, size, the limits as warnings, then a summary
// to confirm before it leaves.
export function Ticket(props: Props) {
  const report = nextEarnings(props.company, new Date().toISOString().slice(0, 10));
  const soon = report && report.days <= EARNINGS_SHOWN_WITHIN_DAYS ? t('Résultats {when}', { when: report.text }) : null;
  const { instrument, lastPrice, account, sizing, limitConfig, plan, submission, priceFirst = false } = props;
  const orderType = props.planOrderType;
  const setOrderType = props.onPlanOrderTypeChange;
  const [review, setReview] = useState<Review | null>(null);
  // Eligible outside regular hours: kept from one order to the next, never with a market entry.
  const [outsideRth, setOutsideRth] = useState(false);
  // The setup picked for this trade: let go once the order leaves, or on another stock.
  const [setup, setSetup] = useState<string | null>(null);
  useEffect(() => setSetup(null), [instrument.symbol]);
  // The entry for the day by default, as IBKR's own; the stop trailing or not. Kept from one order to the next too.
  const [tif, setTif] = useState<Tif>('DAY');
  const [trailUnit, setTrailUnit] = useState<TrailUnit | null>(null);
  const tickOf = useMemo(() => tickRule(instrument), [instrument]);
  const crypto = isCryptoSymbol(instrument.symbol);

  useEffect(() => submission.dismiss(), [plan]);
  // The summary is taken as it opens and sent as taken: the trader confirms the very numbers they read, though the
  // capital and the exchange rate move the quantity meanwhile. A change of plan or of order type closes it.
  useEffect(() => setReview(null), [plan, orderType]);

  if (!account || !sizing) return <p className="px-4 py-6 text-muted">{t('En attente du compte…')}</p>;

  const currency = account.baseCurrency;
  const local = { currency: instrument.currency, fxToBase: sizing.fxToBase };
  const mode = account.mode;
  // The account as the trader picked it: the simulation trades as paper, and says it is the simulation.
  const choice = accountChoice(account);
  const readiness = orderReadiness({
    symbol: instrument.symbol,
    plan,
    sizing,
    account,
    limitConfig,
    orderType,
    lastPrice,
  });
  const { exposure } = readiness;
  const blocker = props.frozen ?? readiness.blocker;
  const cautions = tradeCautions((props.trades ?? []).flatMap((trade) => (trade.closedAt !== null && trade.pnl !== null ? [{ symbol: trade.symbol, openedAt: trade.openedAt, closedAt: trade.closedAt, pnl: trade.pnl }] : [])), instrument.symbol, Date.now());
  const held = account.positions.find((p) => p.symbol === instrument.symbol)?.qty ?? 0;
  const priceText = (price: number) => formatPrice(price, tickOf);

  // What comes over the order alone: its working orders, and the trade tool.
  const rest = (
    <>
      <PendingOrders key={instrument.symbol} orders={account.orders.filter((o) => o.symbol === instrument.symbol)} account={account} drafts={props.orderDrafts} tickOf={tickOf} onDraft={props.onOrderDraft} cancelAsked={props.cancelAsked ?? null} />

      {/* Ticked, a trade: the tool on the chart, a bracket sized by its risk, and the limits. Unticked, an order alone.
          A cryptocurrency takes no bracket at IBKR: the order alone, always. */}
      {!crypto && (
        <label className="flex items-center gap-2 border-b border-rule px-4 py-2.5 text-ink-2">
          <input type="checkbox" checked={props.planShown} onChange={(event) => props.onPlanShown(event.target.checked)} className="accent-[var(--color-set)]" />
          <span>
            {t('Ordre avec stop et objectif')} <span className="max-desk:hidden">{t('(outil sur le graphique)')}</span>
          </span>
        </label>
      )}
    </>
  );

  const openReview = () => {
    if (!plan || !exposure || blocker) return;
    setReview({
      plan,
      orderType,
      exposure,
      breached: readiness.breached,
      outsideRth: outsideRth && orderType === 'LMT' && hasExtendedHours(instrument),
      tif: orderType === 'MKT' ? null : tif,
      trail: trailUnit && trailFrom(plan.entry, plan.stop, trailUnit, tickOf),
    });
  };
  async function send({ plan: sent, orderType: type, exposure: sized, breached, outsideRth: extended, tif: until, trail }: Review) {
    setReview(null);
    props.onConfirmed();
    const placed = await submission.send({
      mode,
      symbol: instrument.symbol,
      side: sent.side,
      orderType: type,
      entry: sent.entry,
      stop: sent.stop,
      target: sent.target,
      qty: sized.qty,
      decision: {
        ...(props.decision && { thesis: props.decision.thesis.slice(0, DECISION_MAX), ...(props.decision.invalidation.length >= DECISION_MIN ? { invalidation: props.decision.invalidation.slice(0, DECISION_MAX) } : {}) }),
        ...(setup && { setup }),
      },
      // Sent past them, written with the order.
      acknowledgedBreaches: breached,
      outsideRth: extended,
      ...(until ? { tif: until } : {}),
      ...(trail ? { trail } : {}),
    });
    if (!placed) return;
    setSetup(null);
    // The next order is sized anew.
    props.onRiskPctChange(DEFAULT_RISK_PCT);
  }

  return (
    <div className="flex min-h-full flex-col">
      {/* On a phone the top bar names the stock and the window's title gives its price: only what they do not say is kept. */}
      <header className={`flex items-baseline justify-between gap-3 border-b border-rule px-4 py-3 max-desk:py-2 ${priceFirst || (held === 0 && !soon) ? 'max-desk:hidden' : ''}`}>
        <div className="min-w-0">
          <p className="text-figure font-bold max-desk:hidden">{instrument.symbol}</p>
          <p className="truncate text-2xs text-muted">
            <span className="max-desk:hidden">
              {t('{name}, {exchange}, en {currency}', { name: instrument.name, exchange: instrument.exchange, currency: instrument.currency })}
              {props.company?.sector ? ` · ${props.company.sector}` : ''}
              {soon && ' · '}
            </span>
            {soon && <span className="text-warning">{soon}</span>}
          </p>
        </div>
        <div className="text-right">
          <p className="text-figure tabular-nums max-desk:hidden" aria-label={t('Dernier prix')}>
            {lastPrice === null ? '—' : priceText(lastPrice)}
          </p>
          {/* What is held, where every order of the window is read against it. */}
          {held !== 0 && (
            <p className={`text-2xs tabular-nums ${held > 0 ? 'text-good-ink' : 'text-critical-ink'}`}>
              {held > 0 ? t('En position : {qty} actions', { qty: formatCount(held) }) : t('À découvert : {qty} actions', { qty: formatCount(-held) })}
            </p>
          )}
        </div>
      </header>

      {!priceFirst && rest}

      {crypto || !props.planShown ? (
        <SimpleOrder
          rest={priceFirst ? rest : null}
          instrument={instrument}
          account={account}
          limitConfig={limitConfig}
          lastPrice={lastPrice}
          tickOf={tickOf}
          side={props.side}
          onSideChange={props.onTicketSide}
          orderType={props.orderType}
          onOrderTypeChange={props.onOrderTypeChange}
          price={props.price}
          onPriceChange={props.onPriceChange}
          legs={props.legs}
          onLegChange={props.onLegChange}
          submission={submission}
          frozen={props.frozen}
          onConfirmed={props.onConfirmed}
          presetQty={props.presetQty ?? null}
        />
      ) : (
        <>
          {/* A continuous future takes a plan for its levels, never an order. */}
          <fieldset disabled={submission.busy} className="contents">
            {/* A box of their own: a section added to a fieldset without one has the browser lay them all out anew, and drop
                the risk bar in the middle of a drag. */}
            <div>
              {plan ? (
                <PlanSection
                  plan={plan}
                  orderType={orderType}
                  tickOf={tickOf}
                  onSideChange={props.onSideChange}
                  onOrderTypeChange={setOrderType}
                  onPlanChange={props.onPlanChange}
                  outsideRth={outsideRth}
                  // Only a US stock has extended hours: elsewhere the box is not shown.
                  onOutsideRthChange={hasExtendedHours(instrument) ? setOutsideRth : undefined}
                  tif={tif}
                  onTifChange={setTif}
                  trailUnit={trailUnit}
                  onTrailUnitChange={setTrailUnit}
                />
              ) : (
                chartOnly(instrument.symbol) && (
                  <Section title={t('Plan')}>
                    <p className="text-2xs text-warning">{chartOnlyMessage(instrument.symbol)}</p>
                  </Section>
                )
              )}
              <SizeSection sizing={sizing} exposure={exposure} currency={currency} local={local} onRiskPctChange={props.onRiskPctChange} onSharesChange={props.onSharesChange} />
              <SetupChoice value={setup} onChange={setSetup} />
              <LimitsSection readiness={readiness} cautions={cautions} />
              <RulesReminder />
            </div>
          </fieldset>

          {plan && (
            <div className={SEND_FOOT}>
              <SendBar
                blocker={blocker}
                ready={
                  exposure && `${t('En envoyant, tu acceptes de perdre {amount} si {symbol} touche {stop}.', { amount: formatMoney(exposure.riskAmount, currency), symbol: instrument.symbol, stop: priceText(plan.stop) })} ${MODE_COPY[choice].account}.`
                }
                label={`${orderHeadline(plan.side, unsized(sizing) ? null : (exposure?.qty ?? 0), instrument.symbol)} ${orderType === 'MKT' ? ORDER_TYPE_COPY.MKT.word : t('à {price}', { price: priceText(plan.entry) })}`}
                mode={mode}
                submission={submission}
                onReview={openReview}
              />
              {review && (
                <OrderRecap
                  // Closed once the quantity it was taken with is no longer the ticket's: the trader confirms the order sent. At
                  // the market each price moves the risk's quantity: the one read is the one sent, or it would close at every tick.
                  open={blocker === null && !submission.busy && (review.orderType === 'MKT' || exposure?.qty === review.exposure.qty)}
                  symbol={instrument.symbol}
                  plan={review.plan}
                  orderType={review.orderType}
                  exposure={review.exposure}
                  mode={choice}
                  currency={currency}
                  local={local}
                  breached={review.breached}
                  outsideRth={review.outsideRth}
                  tif={review.tif}
                  trail={review.trail}
                  tickOf={tickOf}
                  priceText={priceText}
                  onConfirm={() => void send(review)}
                  onBack={() => setReview(null)}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
