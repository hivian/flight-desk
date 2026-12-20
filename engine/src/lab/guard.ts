import { LIMIT_COPY, marketRefusalMessage, planIssueMessage } from '../../../shared/copy.ts';
import { t, translated } from '../../../shared/i18n.ts';
import { LAB_DEFAULTS, type LabOrder, type LabPosition } from '../../../shared/lab.ts';
import { breachedKinds, evaluateOrder, fxRate, marketRefusal, planIssue, quantityFor, type Plan } from '../../../shared/risk.ts';
import type { Account, Check, Currency, FxRates, LimitConfig, OrderType, Side } from '../../../shared/schemas.ts';
import { legAction } from '../../../shared/orders.ts';

// The lab's guard, pure: the same checks as the desk's ticket, with no waiver. A limit breached refuses the order.

export type GuardInput = {
  symbol: string;
  currency: Currency;
  side: Side;
  orderType: OrderType;
  // Null at the market: the plan is measured from the last close.
  entry: number | null;
  stop: number;
  target: number;
  // One of the two: the risk in percent of the NAV, or the shares.
  riskPct?: number;
  qty?: number;
};

export type GuardContext = {
  nav: number;
  cash: number;
  fxToBase: FxRates;
  limits: LimitConfig;
  positions: readonly (LabPosition & { marketPrice: number })[];
  orders: readonly LabOrder[];
  // Entries placed on the clock's day, and the day's realized, in the base currency.
  tradesToday: number;
  dayPnl: number;
  // The stock's last close.
  last: number;
  // Any stock's last close (a waiting entry at the market is measured from it) and its sector.
  lastClose: (symbol: string) => number | null;
  sectorOf: (symbol: string) => string | null;
};

type GuardResult = { kind: 'refused'; reason: string } | { kind: 'ok'; plan: Plan; qty: number; checks: Check[] };

const LIMIT_UNITS = translated<Record<string, string>>({ TRADES_PER_DAY: '', MARGIN_CUSHION_PCT: ' %' });
const unit = (kind: string) => LIMIT_UNITS[kind] ?? ' %';

const workingOrders = (orders: readonly LabOrder[]): Account['orders'] =>
  orders.map((o) => ({
    id: o.id,
    symbol: o.symbol,
    action: legAction(o.side, o.role),
    role: o.role,
    price: o.price,
    orderType: o.orderType,
    currency: o.currency,
    qty: o.qty,
    ownedByDesk: true,
    bracket: o.bracket,
  }));

// The lab's account as the risk checks read one: a cash account, no margin (the cushion is whole), its positions at
// their last close.
function labAccount(ctx: GuardContext): Account {
  return {
    mode: 'paper',
    connected: true,
    baseCurrency: 'EUR',
    nav: ctx.nav,
    grossPositionValue: ctx.positions.reduce((sum, p) => sum + Math.abs(p.qty) * p.marketPrice * fxRate(ctx.fxToBase, p.currency), 0),
    dayPnl: ctx.dayPnl,
    openRiskPct: Number.NaN,
    marginCushion: 1,
    fxToBase: ctx.fxToBase,
    positions: ctx.positions.map((p) => ({ symbol: p.symbol, currency: p.currency, qty: p.qty, avgCost: p.avgCost, marketPrice: p.marketPrice, tracked: true })),
    orders: workingOrders(ctx.orders),
    simulated: true,
    tradesToday: ctx.tradesToday,
    observation: null,
  };
}

// The risk open at once, in the base currency: each waiting entry to its stop, each position from its last close to its
// working stops, a share no stop covers at risk whole. A stop past the last close (a gain locked) risks nothing.
export function openRisk(ctx: Pick<GuardContext, 'positions' | 'orders' | 'fxToBase' | 'lastClose'>): number {
  const entries = ctx.orders.filter((o) => o.role === 'entry');
  let risk = 0;
  for (const entry of entries) {
    const stop = ctx.orders.find((o) => o.bracket === entry.bracket && o.role === 'stop')?.price;
    if (stop == null) continue;
    const from = entry.price ?? ctx.lastClose(entry.symbol) ?? stop;
    risk += entry.qty * Math.abs(from - stop) * fxRate(ctx.fxToBase, entry.currency);
  }
  for (const position of ctx.positions) {
    if (!Number.isFinite(position.marketPrice)) continue;
    const long = position.qty > 0;
    const fx = fxRate(ctx.fxToBase, position.currency);
    let left = Math.abs(position.qty);
    for (const stop of ctx.orders.filter((o) => o.symbol === position.symbol && o.role === 'stop' && !entries.some((e) => e.bracket === o.bracket))) {
      const qty = Math.min(stop.qty, left);
      left -= qty;
      risk += qty * Math.max(0, long ? position.marketPrice - stop.price! : stop.price! - position.marketPrice) * fx;
    }
    risk += left * position.marketPrice * fx;
  }
  return risk;
}

export function guardOrder(input: GuardInput, ctx: GuardContext): GuardResult {
  const refused = (reason: string): GuardResult => ({ kind: 'refused', reason });
  const entry = input.entry ?? ctx.last;
  const plan: Plan = { side: input.side, entry, stop: input.stop, target: input.target };
  const issue = planIssue(plan);
  if (issue) return refused(planIssueMessage(issue, input.side));
  const market = marketRefusal({ ...plan, orderType: input.orderType }, ctx.last);
  if (market) return refused(marketRefusalMessage(market));
  const fx = fxRate(ctx.fxToBase, input.currency);
  if (!(fx > 0)) return refused(t('Devise inconnue.'));
  if (input.qty === undefined && input.riskPct === undefined) return refused(t('Donne le risque en % de la NAV (risk_pct) ou la quantité (qty).'));
  if (input.riskPct !== undefined && !(input.riskPct > 0)) return refused(t('Le risque doit être positif.'));
  const qty = input.qty ?? quantityFor(plan, { riskPct: input.riskPct!, nav: ctx.nav, fxToBase: fx });
  if (!Number.isInteger(qty) || qty < 1) return refused(t('Il faut au moins une action.'));
  const held = ctx.positions.find((p) => p.symbol === input.symbol)?.qty ?? 0;
  if (held !== 0 && (held > 0) !== (input.side === 'LONG')) return refused(t('Une position {symbol} est ouverte dans l’autre sens : clôture-la d’abord.', { symbol: input.symbol }));
  const { checks } = evaluateOrder(plan, qty, labAccount(ctx), fx, ctx.limits, input.symbol);
  const breached = breachedKinds(checks);
  if (breached.length > 0) {
    const named = breached.map((kind) => {
      const check = checks.find((c) => c.kind === kind)!;
      return `${LIMIT_COPY[kind]} ${check.measured.toFixed(2)}${unit(kind)} > ${check.limit}${unit(kind)}`;
    });
    return refused(t('Limite dépassée : {limits}. La taille ou le stop doivent changer ; les limites, non.', { limits: named.join(' ; ') }));
  }
  const reserved = ctx.orders.filter((o) => o.role === 'entry').reduce((sum, o) => sum + o.qty * (o.price ?? ctx.last) * fxRate(ctx.fxToBase, o.currency), 0);
  const notional = qty * entry * fx;
  if (notional > ctx.cash - reserved) {
    return refused(t('Liquidités insuffisantes : {needed} demandés, {available} disponibles (compte sans marge).', { needed: Math.round(notional), available: Math.round(ctx.cash - reserved) }));
  }
  const sector = ctx.sectorOf(input.symbol);
  if (sector !== null) {
    const taken = new Set([...ctx.positions.map((p) => p.symbol), ...ctx.orders.filter((o) => o.role === 'entry').map((o) => o.symbol)].filter((s) => s !== input.symbol && ctx.sectorOf(s) === sector));
    if (taken.size >= LAB_DEFAULTS.maxPerSector) return refused(t('Secteur {sector} déjà pris par {symbols} : {max} valeurs d’un même secteur au plus.', { sector, symbols: [...taken].join(', '), max: LAB_DEFAULTS.maxPerSector }));
  }
  const heat = ((openRisk(ctx) + qty * Math.abs(entry - input.stop) * fx) / ctx.nav) * 100;
  if (heat > LAB_DEFAULTS.maxOpenRiskPct) return refused(t('Risque ouvert total {pct} % de la NAV avec cet ordre, au-delà de {max} % : réduis la taille, ou attends qu’un stop remonte ou qu’une position se ferme.', { pct: heat.toFixed(2), max: LAB_DEFAULTS.maxOpenRiskPct }));
  return { kind: 'ok', plan, qty, checks };
}
