import { formatCount, formatPct, formatQuote } from './format.ts';
import { msg, t, translated } from './i18n.ts';
import { deskTimeZone } from './time.ts';
import type { MarketRefusal, PlanIssue } from './risk.ts';
import { foreignListing, indexTicker, isMetal, type Check, type CloseUnit, type CoachingKind, type LimitChangeKind, type OrderType, type PlanLevel, type Quotes, type QuoteSession, type ReviewVerdict, type RuleStatus, type Side, type AccountChoice, type Tif } from './schemas.ts';

// The desk's words, in French here and read in its language (translated tables, t() sentences): the trading vocabulary
// kept the same everywhere, on the page, in the engine's refusals and in the alerts to Hermes.

export const LEVEL_COPY = translated<Record<PlanLevel, { label: string; subject: string; object: string }>>({
  target: { label: msg('Objectif'), subject: msg("L'objectif"), object: msg("l'objectif") },
  entry: { label: msg('Entrée'), subject: msg("L'entrée"), object: msg("l'entrée") },
  stop: { label: msg('Stop'), subject: msg('Le stop'), object: msg('le stop') },
});

// short: on a chart line or a button, where « à découvert » would not fit.
export const SIDE_COPY = translated<Record<Side, { label: string; short: string; verb: string; sent: string; newPlan: string }>>({
  LONG: { label: msg('Achat'), short: msg('Achat'), verb: msg('Acheter'), sent: msg('Achat envoyé'), newPlan: msg('Achat') },
  SHORT: {
    label: msg('Vente à découvert'),
    short: msg('Vente'),
    verb: msg('Vendre à découvert'),
    sent: msg('Vente à découvert envoyée'),
    newPlan: msg('Vente'),
  },
});

// `lamp`: a phone's, beside the stock and its report.
export const MODE_COPY = translated<Record<AccountChoice, { account: string; lamp: string; money: string }>>({
  paper: { account: msg('Compte démo'), lamp: msg('Démo'), money: msg('argent fictif') },
  live: { account: msg('Compte réel'), lamp: msg('Réel'), money: msg('argent réel') },
  sim: { account: msg('Simulation'), lamp: msg('Simu'), money: msg('actions US, Alpaca, différé 15 min') },
});

// Where the account's orders go, in the trader's messages: at IBKR on the paper and live accounts, or in the Simulation.
export const atBroker = (simulated: boolean | undefined) => (simulated ? t('dans la Simulation') : t('chez IBKR'));

// What a note of Hermes is, in the journal and in its notice; one on a stock goes by « Par valeur » in the journal.
export const NOTE_LABEL: Record<CoachingKind | 'stock', string> = translated({
  weekly: msg('Revue de la semaine'),
  review: msg("Revue d'observation"),
  signal: msg('Signal du jour'),
  stock: msg('Par valeur'),
  note: msg('Note'),
  conversation: msg('Conversation'),
});

// The unit of a price alert that waits for a bar's close: « clôture 1 h ».
export const CLOSE_UNIT_COPY = translated<Record<CloseUnit, string>>({
  '5m': msg('5 min'),
  '15m': msg('15 min'),
  '30m': msg('30 min'),
  '1h': msg('1 h'),
  '2h': msg('2 h'),
  '4h': msg('4 h'),
  '1D': msg('1 jour'),
});

export const QUOTES_COPY = translated<Record<Quotes, string | null>>({
  realtime: null,
  delayed: msg('Cotations différées de 15 min'),
  alpaca: msg('Prix réels d’Alpaca (toutes les places US), différés de 15 min : la Simulation exécute tes ordres sur eux'),
  unavailable: msg('Alpaca ne couvre que les actions américaines : aucun prix pour cette valeur dans la Simulation'),
});

export const LIMIT_COPY = translated<Record<LimitChangeKind, string>>({
  TRADE_RISK_PCT: msg('Risque de ce trade'),
  POSITION_PCT: msg('Taille de la position'),
  DAY_LOSS_PCT: msg('Perte du jour au stop'),
  TRADES_PER_DAY: msg('Trades du jour'),
  MARGIN_CUSHION_PCT: msg('Réserve de marge actuelle'),
  DAY_LOCK: msg('Verrou du jour'),
});

// Why the day's lock holds an order that opens or adds to a position, and until when; null while it holds none.
export function dayLockMessage(reached: readonly Check[]): string | null {
  const first = reached[0];
  if (!first) return null;
  const why =
    first.kind === 'TRADES_PER_DAY'
      ? t('limite de {trades} par jour atteinte', { trades: t('{count} trade', { count: first.limit }) })
      : Number.isFinite(first.measured)
        ? t('perte du jour de {loss}, ta limite est {limit}', { loss: formatPct(first.measured, 2), limit: formatPct(first.limit, 2) })
        : t('perte du jour inconnue, IBKR ne l’a pas encore donnée');
  // The desk's midnight, named by its zone's city: « Europe/Paris » is Paris.
  const city = deskTimeZone.split('/').at(-1)!.replaceAll('_', ' ');
  return t('Verrou du jour ({why}) : aucun nouvel ordre d’entrée avant minuit, heure de {city}. Sorties, stops et annulations restent permis.', { why, city });
}

export function planIssueMessage(issue: PlanIssue, side: Side): string {
  const long = side === 'LONG';
  switch (issue) {
    case 'MISSING_PRICE':
      return t('Il manque un prix.');
    case 'NON_POSITIVE_PRICE':
      return t('Un prix doit être positif.');
    case 'STOP_WRONG_SIDE':
      return long ? t("Le stop doit être sous l'entrée.") : t("Le stop doit être au-dessus de l'entrée.");
    case 'TARGET_WRONG_SIDE':
      return long ? t("L'objectif doit être au-dessus de l'entrée.") : t("L'objectif doit être sous l'entrée.");
  }
}

export function marketRefusalMessage(refusal: MarketRefusal): string {
  const price = formatQuote(refusal.last);
  if (refusal.kind === 'STOP_CROSSED') return t("Le stop est déjà franchi, le cours est à {price} : il se déclencherait dès l'entrée.", { price });
  if (refusal.kind === 'EXIT_THROUGH_MARKET') {
    return refusal.role === 'stop'
      ? t('Ce stop se déclencherait tout de suite, le cours est à {price}. Pour sortir maintenant, prends un ordre au marché.', { price })
      : t("Cet objectif s'exécuterait tout de suite, le cours est à {price}. Pour sortir maintenant, prends un ordre au marché.", { price });
  }
  return refusal.side === 'LONG'
    ? t('Un achat stop sous le cours partirait tout de suite au marché, le cours est à {price}. Prends un ordre limite ou au marché.', { price })
    : t('Une vente stop au-dessus du cours partirait tout de suite au marché, le cours est à {price}. Prends un ordre limite ou au marché.', { price });
}

export const offTickMessage = (level: PlanLevel, tick: number) => t("{level} n'est pas sur le pas de cotation ({tick}).", { level: LEVEL_COPY[level].subject, tick: String(tick) });

// A plan against the shares held: say what is held, and where to close it.
export const againstPositionMessage = (symbol: string, held: number) =>
  held > 0
    ? t("Tu détiens {qty} {symbol} : un trade vendeur retournerait la position, son stop et son objectif encore actifs. Solde d'abord par un ordre simple au marché.", { qty: formatCount(held), symbol })
    : t("Tu es à découvert de {qty} {symbol} : un trade acheteur retournerait la position, son stop et son objectif encore actifs. Solde d'abord par un ordre simple au marché.", { qty: formatCount(-held), symbol });

export const chartOnlyMessage = (symbol: string) => {
  const foreign = foreignListing(symbol);
  if (indexTicker(symbol)) return t('{symbol} est un indice : il se suit sur le graphique, aucun ordre ne part dessus.', { symbol });
  if (isMetal(symbol)) return t('{symbol} est un métal au comptant : il se suit sur le graphique, aucun ordre ne part dessus.', { symbol });
  if (foreign) return t('{symbol} est coté en {currency}, une devise que le poste ne trade pas : il se suit sur le graphique, aucun ordre ne part dessus.', { symbol, currency: foreign.currency });
  return t('{symbol} est un future continu : il se suit sur le graphique, aucun ordre ne part dessus.', { symbol });
};
// What IBKR refuses on a cryptocurrency (its contract lists no STP, no OCA): the desk says it before sending.
export const CRYPTO_RULES = translated({
  orderType: msg('IBKR ne prend pas de stop sur une cryptomonnaie : ordre au marché ou limite seulement.'),
  legs: msg('IBKR ne prend ni stop ni objectif attachés sur une cryptomonnaie : la position reste sans protection côté courtier.'),
  amount: msg('Un achat de cryptomonnaie au marché se fait pour un montant, en devise : entre le montant.'),
});

// A verdict against the plan of a desk order, its stop and its target. The ids stay those of the verdicts kept.
export const VERDICT_COPY = translated<Record<ReviewVerdict, string>>({
  plan_followed: msg('Plan suivi'),
  early_exit: msg('Sortie anticipée'),
  ignored_invalidation: msg('Stop non respecté'),
  wrong_thesis: msg('Stop touché'),
  lucky_win: msg('Gain chanceux'),
});
// What each verdict means, for Hermes.
export const VERDICT_MEANING: Record<ReviewVerdict, string> = {
  plan_followed: 'exit at the target, or as the plan said',
  wrong_thesis: 'exit at the stop as placed: the plan held, the setup failed',
  early_exit: 'closed before the stop and the target',
  ignored_invalidation: 'stop moved away, cancelled or missing, ending in a loss',
  lucky_win: 'same breach, ending in a gain',
};

// A rule's state, as a word after « Une règle ».
export const RULE_STATUS_COPY = translated<Record<RuleStatus, string>>({ proposed: msg('proposée'), adopted: msg('adoptée'), rejected: msg('refusée'), retired: msg('retirée') });

// An order type as the ticket offers it, and in a sentence (« Ordre limite »).
export const ORDER_TYPE_COPY = translated<Record<OrderType, { label: string; title: string; word: string }>>({
  LMT: { label: msg('Limite'), title: msg("S'exécute au prix d'entrée ou mieux"), word: msg('limite') },
  STP: { label: msg('Stop'), title: msg("Se déclenche quand le prix atteint l'entrée"), word: msg('stop') },
  STPLMT: { label: msg('Stop limite'), title: msg('Se déclenche au stop et place une limite : le seul stop qui s’exécute hors séance'), word: msg('stop limite') },
  MKT: { label: msg('Marché'), title: msg('Exécution immédiate au prix du marché'), word: msg('au marché') },
});

// How long an order works, as the ticket offers it; tag: in the working orders' list.
export const TIF_COPY = translated<Record<Tif, { label: string; tag: string; title: string }>>({
  DAY: { label: msg('Jour'), tag: msg('Jour'), title: msg('Valable pour la séance du jour, annulé à la clôture') },
  GTC: { label: msg('À révocation'), tag: msg('GTC'), title: msg("Gardé jusqu'à son exécution ou son annulation (IBKR l'annule au plus tard à la fin du trimestre suivant)") },
});
// A trailing stop, on its chart line and in the lists.
export const TRAILING_STOP = msg('Stop suiveur');

// A trade outside the regular session, tagged on the chart's price axis.
export const SESSION_COPY = translated<Record<QuoteSession, { tag: string; label: string }>>({
  regular: { tag: '', label: msg('Séance') },
  pre: { tag: msg('PRÉ'), label: msg('Pré-marché') },
  post: { tag: msg('POST'), label: msg('Après-bourse') },
  overnight: { tag: msg('NUIT'), label: msg('Nuit') },
});
