import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { LEVEL_COPY, ORDER_TYPE_COPY, SIDE_COPY, planIssueMessage } from '../../../shared/copy.ts';
import { VOICE_INDICATORS, VoiceIndicator, type DeskCommand } from '../../../shared/desk-voice.ts';
import { formatPct, formatPrice, formatQty, formatR } from '../../../shared/format.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { LAB_ENABLED } from '../../../shared/lab.ts';
import { workingExits } from '../../../shared/orders.ts';
import { DEFAULT_RISK_PCT, exposure, planIssue, quantityFor, sizingFor, snapToTick, tickRule, type Plan } from '../../../shared/risk.ts';
import { Period, PLAN_LEVELS, Ticker, type Account, type Instrument, type OrderType, type PlanLevel, type Side, type Watchlist, type WorkingOrder } from '../../../shared/schemas.ts';
import type { DeskVoice } from '../voice/desk-voice.ts';
import { readable, refusal } from './common.ts';

// The desk driven by voice: what Hermes does on the trader's screen while they talk (Cmd+E). A stock, a unit of time,
// a page or a list brought up; indicators added or taken off; an order, a change or a cancel PREPARED in the ticket.
// None of these tools reaches IBKR: the page shows, the trader sends. Out of a voice turn they refuse.
export type VoiceDesk = {
  voice: DeskVoice;
  instruments: () => Instrument[];
  account: () => Account;
  watchlists: () => Watchlist[];
  // The last price the desk knows of a stock: where a plan at the market starts; null without bars.
  lastPrice: (symbol: string) => Promise<number | null>;
};

// The tools change the screen, never the account: the same call twice shows the same thing.
const ON_SCREEN = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
// The pages as the trader names them, to the page's own names.
const PAGES = { chart: 'chart', trades: 'trades', performance: 'analysis', journal: 'journal', lab: 'lab', rules: 'limits', settings: 'settings' } as const;
type Page = keyof typeof PAGES;
const OPEN_PAGES = (Object.keys(PAGES) as Page[]).filter((page) => page !== 'lab' || LAB_ENABLED) as [Page, ...Page[]];
const PAGE_LABEL = translated<Record<Page, string>>({
  chart: msg('Graphique'),
  trades: msg('Trades'),
  performance: msg('Performance'),
  journal: msg('Journal'),
  lab: msg('Labo'),
  rules: msg('Règles'),
  settings: msg('Réglages'),
});
const ORDER_TYPES = { limit: 'LMT', stop: 'STP', market: 'MKT' } as const satisfies Record<string, OrderType>;
const SIDES = { buy: 'LONG', sell: 'SHORT' } as const satisfies Record<string, Side>;

const NOT_TALKING = msg("Ces outils ne servent que pendant une conversation au poste : aucune page ne parle avec toi en ce moment.");
const NOT_FOLLOWED = msg("{symbol} n'est pas suivie par le poste : ajoute-la d'abord à une watchlist.");
// Said with every order prepared: the ticket is on screen, nothing has left.
const PREPARED = msg("Rien n'est envoyé : le ticket est ouvert sur le poste, le trader le vérifie et l'envoie lui-même.");

const findStock = (desk: VoiceDesk, symbol: string) => desk.instruments().find((i) => i.symbol === symbol);
// A list's name as said: case and accents aside.
const spoken = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

// The desk's own working order the trader means: by its id, or by its stock and level when there is one of them.
function findOrder(account: Account, { orderId, symbol, level }: { orderId?: string; symbol?: string; level?: PlanLevel }): WorkingOrder | string {
  const own = account.orders.filter((order) => order.ownedByDesk);
  if (orderId) return own.find((order) => order.id === orderId) ?? t('Aucun ordre en attente du poste ne porte cet identifiant.');
  const matching = own.filter((order) => order.symbol === symbol && (!level || order.role === level));
  if (matching.length === 1) return matching[0]!;
  if (matching.length === 0) return t('Aucun ordre en attente du poste sur {symbol}{level}.', { symbol: symbol ?? '', level: level ? ` (${LEVEL_COPY[level].object})` : '' });
  return t('Plusieurs ordres correspondent, donne son identifiant : {orders}.', { orders: matching.map((o) => `${o.id} (${LEVEL_COPY[o.role].object}, ${o.price ?? t('au marché')})`).join(', ') });
}

export function registerVoiceTools(server: McpServer, desk: VoiceDesk): void {
  // Every tool asks the page in conversation; none while no page talks.
  const send = (command: DeskCommand, text: string, answer: Record<string, unknown>) =>
    desk.voice.command(command, text) ? readable({ ...answer, shown: text }) : refusal(t(NOT_TALKING));

  server.registerTool(
    'show_on_desk',
    {
      description:
        `During a conversation at the desk, brings to the trader's screen what they ask: a stock the desk follows (its chart), a unit of time, a page (${OPEN_PAGES.join(', ')}) or a watchlist by its name. Several at once in one call: « open Nvidia in 15 minutes » is symbol and period.`,
      inputSchema: {
        symbol: Ticker.optional(),
        period: Period.optional(),
        page: z.enum(OPEN_PAGES).optional(),
        watchlist: z.string().trim().min(1).max(60).optional().describe('A watchlist by its name, as list_watchlists gives them.'),
      },
      annotations: ON_SCREEN,
    },
    async ({ symbol, period, page, watchlist }) => {
      if (!symbol && !period && !page && !watchlist) return refusal(t('Rien à montrer : nomme une valeur, une unité de temps, une page ou une watchlist.'));
      if (symbol && !findStock(desk, symbol)) return refusal(t(NOT_FOLLOWED, { symbol }));
      const list = watchlist ? desk.watchlists().find((each) => spoken(each.name) === spoken(watchlist)) : undefined;
      if (watchlist && !list) return refusal(t('Pas de watchlist « {name} » ; il y a : {names}.', { name: watchlist, names: desk.watchlists().map((each) => each.name).join(', ') }));
      // A stock or a unit of time is seen on the chart.
      const view = page ? PAGES[page] : symbol || period ? 'chart' : undefined;
      const text = [symbol, period, page && PAGE_LABEL[page], list && t('watchlist {name}', { name: list.name })].filter(Boolean).join(' · ');
      return send({ kind: 'show', ...(symbol ? { symbol } : {}), ...(period ? { period } : {}), ...(view ? { view } : {}), ...(list ? { watchlist: list.id } : {}) }, text, { symbol, period, page, watchlist: list?.name });
    },
  );

  server.registerTool(
    'set_indicators',
    {
      description: `During a conversation at the desk, adds indicators to the trader's chart or takes them off, by the chart's names: ${Object.entries(VOICE_INDICATORS)
        .map(([name, said]) => `${name} (${said})`)
        .join(', ')}.`,
      inputSchema: { add: z.array(VoiceIndicator).max(8).default([]), remove: z.array(VoiceIndicator).max(8).default([]) },
      annotations: ON_SCREEN,
    },
    async ({ add, remove }) => {
      if (add.length === 0 && remove.length === 0) return refusal(t('Nomme un indicateur à ajouter ou à retirer.'));
      const text = [...add.map((name) => `+ ${name}`), ...remove.map((name) => `− ${name}`)].join(' · ');
      return send({ kind: 'indicators', add, remove }, text, { added: add, removed: remove });
    },
  );

  server.registerTool(
    'prepare_order',
    {
      description:
        "During a conversation at the desk, PREPARES an order in the desk's ticket, never sends it: the trader checks it and sends it with a click. With a stop and a target, a trade drawn on the chart and sized by the risk (riskPct, % of the account; the desk's default otherwise) or by the shares named; without them, an order alone that needs its shares. The answer gives the size and the risk to say aloud; then tell the trader the ticket is ready for them to check and send.",
      inputSchema: {
        symbol: Ticker,
        side: z.enum(['buy', 'sell']).describe('sell opens a short; to close a position use prepare_exit.'),
        entry: z.number().positive().optional().describe('The entry price; none: at the market (a trade with a stop then starts from the last price).'),
        stop: z.number().positive().optional(),
        target: z.number().positive().optional(),
        riskPct: z.number().min(0.05).max(5).optional().describe('The risk at the stop, in % of the account.'),
        shares: z.number().positive().optional(),
        type: z.enum(['limit', 'stop', 'market']).optional().describe('For an order alone: limit by default with an entry, market without.'),
        thesis: z.string().trim().max(300).optional().describe("Why, in the trader's words: kept with the order as its decision."),
      },
      annotations: ON_SCREEN,
    },
    async ({ symbol, side: said, entry, stop, target, riskPct, shares, type, thesis }) => {
      const stock = findStock(desk, symbol);
      if (!stock) return refusal(t(NOT_FOLLOWED, { symbol }));
      const side = SIDES[said];
      const account = desk.account();
      const tickOf = tickRule(stock);
      if ((stop === undefined) !== (target === undefined)) return refusal(t('Un trade avec plan demande un stop et un objectif ; un ordre seul, aucun des deux.'));

      if (stop !== undefined && target !== undefined) {
        const start = entry ?? (await desk.lastPrice(symbol));
        if (start === null) return refusal(t('Pas de cours connu sur {symbol} : donne le prix d’entrée.', { symbol }));
        const plan: Plan = { side, entry: snapToTick(start, tickOf), stop: snapToTick(stop, tickOf), target: snapToTick(target, tickOf) };
        const issue = planIssue(plan);
        if (issue) return refusal(planIssueMessage(issue, side));
        const risk = riskPct ?? DEFAULT_RISK_PCT;
        const sizing = sizingFor(account, stock, risk);
        const qty = shares ?? quantityFor(plan, sizing);
        if (!Number.isFinite(qty)) return refusal(t('{symbol} est cotée dans une devise que le compte ne mesure pas : graphique seulement.', { symbol }));
        if (qty <= 0) return refusal(t('À ce stop, {risk} du compte ne paie pas une seule action : éloigne moins le stop ou prends plus de risque.', { risk: formatPct(risk, 2) }));
        const measured = exposure(plan, qty, sizing);
        const text = t('{side} {qty} {symbol} à {entry}, stop {stop}, objectif {target} : vérifie le ticket et envoie.', { side: SIDE_COPY[side].short, qty: formatQty(qty), symbol, entry: formatPrice(plan.entry, tickOf), stop: formatPrice(plan.stop, tickOf), target: formatPrice(plan.target, tickOf) });
        return send(
          { kind: 'plan', symbol, ...plan, riskPct: risk, ...(shares ? { shares } : {}), thesis: thesis || t('Préparé à la voix avec Hermes.') },
          text,
          { prepared: 'trade', ...plan, qty, riskAmount: Math.round(measured.riskAmount), riskPct: Number(measured.riskPct.toFixed(2)), currency: account.baseCurrency, reward: formatR(measured.rewardR), positionPct: Number(measured.notionalPct.toFixed(1)), note: t(PREPARED) },
        );
      }

      if (!shares) return refusal(t('Un ordre sans stop ni objectif demande un nombre d’actions.'));
      const orderType = ORDER_TYPES[type ?? (entry === undefined ? 'market' : 'limit')];
      if (orderType !== 'MKT' && entry === undefined) return refusal(t('Un ordre {type} demande son prix.', { type: ORDER_TYPE_COPY[orderType].word }));
      const price = orderType === 'MKT' ? null : snapToTick(entry!, tickOf);
      const text = t('{side} {qty} {symbol} {type}{price} : vérifie le ticket et envoie.', { side: SIDE_COPY[side].short, qty: formatQty(shares), symbol, type: ORDER_TYPE_COPY[orderType].word, price: price === null ? '' : ` ${formatPrice(price, tickOf)}` });
      return send({ kind: 'order', symbol, side, orderType, price, qty: shares }, text, { prepared: 'order', side, qty: shares, orderType, price, note: t(PREPARED) });
    },
  );

  server.registerTool(
    'prepare_exit',
    {
      description: 'During a conversation at the desk, PREPARES the exit of a position held, whole or in part (fraction: 0.5 for half), at the market or at a limit price, in the ticket: the trader sends it.',
      inputSchema: {
        symbol: Ticker,
        fraction: z.number().gt(0).max(1).optional(),
        shares: z.number().positive().optional(),
        price: z.number().positive().optional().describe('A limit price; none: at the market.'),
      },
      annotations: ON_SCREEN,
    },
    async ({ symbol, fraction, shares, price }) => {
      const stock = findStock(desk, symbol);
      if (!stock) return refusal(t(NOT_FOLLOWED, { symbol }));
      const held = desk.account().positions.find((p) => p.symbol === symbol)?.qty ?? 0;
      if (held === 0) return refusal(t('Aucune position sur {symbol}.', { symbol }));
      const lot = stock.lotSize ?? 1;
      const wanted = shares ?? Math.abs(held) * (fraction ?? 1);
      const qty = Math.min(Math.abs(held), Math.max(lot, Math.round(wanted / lot) * lot));
      const side: Side = held > 0 ? 'SHORT' : 'LONG';
      const orderType: OrderType = price === undefined ? 'MKT' : 'LMT';
      const tickOf = tickRule(stock);
      const limit = price === undefined ? null : snapToTick(price, tickOf);
      // The stop and target at work count with the exit at IBKR: past the position, it refuses the lot as a short sale.
      // The whole position at the market is handled by the desk, which cancels them first.
      // ponytail: the pairing the desk does for a limit exit beside a lone exit is not counted here; the ticket's own
      // check has the last word.
      const working = workingExits(desk.account().orders, symbol, held > 0 ? 'SELL' : 'BUY');
      const blocked = working > 0 && qty + working > Math.abs(held) && !(orderType === 'MKT' && qty === Math.abs(held));
      const text = blocked
        ? t('Sortie de {qty} {symbol} préparée, mais le stop et l’objectif couvrent déjà {working} actions : annule-les d’abord, ou sors tout.', { qty: formatQty(qty), symbol, working: formatQty(working) })
        : t('Sortie de {qty} {symbol} sur {held} {type}{price} : vérifie le ticket et envoie.', { qty: formatQty(qty), symbol, held: formatQty(Math.abs(held)), type: ORDER_TYPE_COPY[orderType].word, price: limit === null ? '' : ` ${formatPrice(limit, tickOf)}` });
      return send({ kind: 'order', symbol, side, orderType, price: limit, qty }, text, {
        prepared: 'exit',
        qty,
        held,
        orderType,
        price: limit,
        ...(blocked ? { blocked: t('IBKR refuserait cette sortie : le stop et l’objectif en place vendent déjà {working} actions sur {held}. Dis-le au trader : annuler ces ordres d’abord, ou sortir toute la position au marché.', { working, held: Math.abs(held) }) } : {}),
        note: t(PREPARED),
      });
    },
  );

  const which = {
    orderId: z.string().min(1).max(64).optional().describe('The order, as get_account lists it.'),
    symbol: Ticker.optional(),
    level: z.enum(PLAN_LEVELS).optional().describe("Which of the stock's orders: entry, stop or target."),
  };

  server.registerTool(
    'prepare_order_change',
    {
      description: "During a conversation at the desk, PREPARES a new price for one of the desk's working orders (a stop raised, a target moved), by its id or by its stock and level: the ticket shows it, the trader applies it.",
      inputSchema: { ...which, price: z.number().positive() },
      annotations: ON_SCREEN,
    },
    async ({ orderId, symbol, level, price }) => {
      if (!orderId && !symbol) return refusal(t("Nomme l'ordre : son identifiant, ou sa valeur et son niveau."));
      const order = findOrder(desk.account(), { orderId, symbol, level });
      if (typeof order === 'string') return refusal(order);
      const stock = findStock(desk, order.symbol);
      const tickOf = stock ? tickRule(stock) : () => 0.01;
      const to = snapToTick(price, tickOf);
      const text = t('{level} {symbol} : {from} → {to}, applique-le dans le ticket.', { level: LEVEL_COPY[order.role].label, symbol: order.symbol, from: order.price === null ? t('au marché') : formatPrice(order.price, tickOf), to: formatPrice(to, tickOf) });
      return send({ kind: 'move', symbol: order.symbol, orderId: order.id, price: to }, text, { prepared: 'change', orderId: order.id, level: order.role, from: order.price, to, note: t('Rien n’est changé : le trader applique le nouveau prix dans le ticket.') });
    },
  );

  server.registerTool(
    'prepare_cancel',
    {
      description: "During a conversation at the desk, asks the trader on screen to confirm the cancel of one of the desk's working orders, by its id or by its stock and level. Cancelling an entry cancels its stop and target too.",
      inputSchema: which,
      annotations: ON_SCREEN,
    },
    async ({ orderId, symbol, level }) => {
      if (!orderId && !symbol) return refusal(t("Nomme l'ordre : son identifiant, ou sa valeur et son niveau."));
      const order = findOrder(desk.account(), { orderId, symbol, level });
      if (typeof order === 'string') return refusal(order);
      const text = t('Supprimer {level} {symbol} : confirme sur le poste.', { level: LEVEL_COPY[order.role].object, symbol: order.symbol });
      return send({ kind: 'cancel', symbol: order.symbol, orderId: order.id }, text, { prepared: 'cancel', orderId: order.id, level: order.role, note: t('Rien n’est annulé : le trader confirme sur le poste.') });
    },
  );
}
