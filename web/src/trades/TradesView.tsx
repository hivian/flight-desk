import { useState, type ReactNode } from 'react';
import type { Account, ListingCurrency, Instrument, Quote, TradeSummary, WorkingOrder } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { atBroker, ORDER_TYPE_COPY } from '../../../shared/copy.ts';
import { tagName, type JournalTag } from '../../../shared/journal-tags.ts';
import { positionPnl, tickOfStock, type TickRule } from '../../../shared/risk.ts';
import { errorText, patchJson } from '../api.ts';
import { useJournalTags } from '../limits/journal-tags.ts';
import { DATE_TIME, formatPrice, formatQty, formatQuote, formatR, SIDE_TAG, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { CancelOrderDialog } from '../ticket/CancelOrderDialog.tsx';
import { useCancelOrder } from '../ticket/use-cancel-order.ts';
import { usePhone } from '../shell/use-phone.ts';
import { LoadState, Menu, toolClass, ViewHeader } from '../ui.tsx';
import { TradeCardDialog } from './TradeCardDialog.tsx';
import { cardFigures } from './trade-card.ts';
import { useTrades } from './use-trades.ts';
import { t } from '../../../shared/i18n.ts';

const cell = 'px-3 py-2 text-right tabular-nums';
// Every column shrinks to its content; the last one, empty, takes what is left.
const narrow = 'w-px px-3 py-2 font-normal';
const quiet = 'text-muted';
// How the trades are ordered: the open ones always on top, then the latest event first (its close, else its open), or
// by stock, result or R.
type Order = 'recent' | 'symbol' | 'pnl' | 'r';
const latest = (trade: TradeSummary) => trade.closedAt ?? trade.openedAt;
const ORDERS: Record<Order, (a: TradeSummary, b: TradeSummary) => number> = {
  recent: (a, b) => latest(b) - latest(a),
  symbol: (a, b) => a.symbol.localeCompare(b.symbol) || latest(b) - latest(a),
  // The open ones by their open result, which the view fills in.
  pnl: (a, b) => (b.pnl ?? -Infinity) - (a.pnl ?? -Infinity),
  r: (a, b) => (b.r ?? -Infinity) - (a.r ?? -Infinity),
};
const openFirst = (a: TradeSummary, b: TradeSummary) => Number(b.closedAt === null) - Number(a.closedAt === null);

// What an open trade's position is worth against its cost, at the last price, in the account's currency: the figure of
// the chart's position line. Null without its position on that side, a price or a rate: never a made-up zero.
function openPnl(trade: TradeSummary, account: Account | null, quote: Quote | undefined): number | null {
  const position = account?.positions.find((p) => p.symbol === trade.symbol && p.qty !== 0 && p.qty > 0 === (trade.side === 'LONG'));
  if (!account || !position) return null;
  const { amount } = positionPnl(position, quote?.last ?? position.marketPrice, account.fxToBase);
  return Number.isFinite(amount) ? amount : null;
}

function Pnl({ trade, currency }: { trade: TradeSummary; currency: ListingCurrency }) {
  if (trade.pnl === null) return <span className={quiet}>—</span>;
  return (
    <span className={signClass(trade.pnl)} title={trade.closedAt === null ? t('Latent, au dernier cours, sur la taille encore détenue') : t('Net des frais')}>
      <Money value={trade.pnl} currency={currency} signed />
    </span>
  );
}

// The setup filter's choice for the trades without one: no tag id has a `!`.
const NO_SETUP = '!none';

// Picked in the ticket, the setup is part of the decision and stays as sent; otherwise the trader sets it here, a
// retired one still shown on the trades that carry it.
function SetupCell({ trade, setups, onChange }: { trade: TradeSummary; setups: JournalTag[]; onChange: (setup: string | null) => void }) {
  if (trade.decision?.setup) return <span title={t('Choisi dans le ticket')}>{tagName(setups, trade.decision.setup)}</span>;
  return (
    <select aria-label={t('Setup du trade {symbol}', { symbol: trade.symbol })} value={trade.setup ?? ''} onChange={(event) => onChange(event.target.value || null)} className="field max-w-40 max-desk:max-w-56 border-transparent bg-transparent px-1 py-0.5 text-2xs hover:border-rule">
      <option value="">—</option>
      {setups
        .filter((tag) => !tag.retired || tag.id === trade.setup)
        .map((tag) => (
          <option key={tag.id} value={tag.id}>
            {tag.name}
          </option>
        ))}
    </select>
  );
}

// The mistakes of a closed trade, ticked in a list under its button: the trader's own tags, those Hermes proposed with
// his verdict marked beside, for the trader to take or leave.
function MistakesCell({ trade, mistakes, onChange }: { trade: TradeSummary; mistakes: JournalTag[]; onChange: (ids: string[]) => void }) {
  const proposed = trade.review?.mistakes ?? [];
  const names = (ids: readonly string[]) => ids.map((id) => tagName(mistakes, id)).join(', ');
  return (
    <Menu
      id={`mistakes-${trade.id}`}
      label={t('Erreurs du trade {symbol}', { symbol: trade.symbol })}
      className={`${toolClass} max-w-48 text-2xs`}
      button={
        trade.mistakes.length > 0 ? (
          <span className="truncate text-critical-ink">{names(trade.mistakes)}</span>
        ) : (
          <span className="truncate text-muted">{proposed.length > 0 ? t('Hermes : {names}', { names: names(proposed) }) : '+'}</span>
        )
      }
    >
      {mistakes
        .filter((tag) => !tag.retired || trade.mistakes.includes(tag.id))
        .map((tag) => (
          <label key={tag.id} className="flex items-center gap-2 rounded-control px-2 py-1 text-2xs whitespace-nowrap hover:bg-raised">
            <input
              type="checkbox"
              checked={trade.mistakes.includes(tag.id)}
              onChange={(event) => onChange(event.target.checked ? [...trade.mistakes, tag.id] : trade.mistakes.filter((id) => id !== tag.id))}
            />
            {tag.name}
            {proposed.includes(tag.id) && <span className="ml-auto pl-3 text-muted">{t('proposée par Hermes')}</span>}
          </label>
        ))}
    </Menu>
  );
}

const SIDE_OF = { BUY: 'LONG', SELL: 'SHORT' } as const;

type PendingProps = { order: WorkingOrder; tickOf: TickRule; busy: boolean; onCancel: (order: WorkingOrder) => void };

// A trade not opened yet: its entry sent and still waiting at IBKR (a market order before the open, a limit not reached),
// cancellable from here when the desk sent it.
function PendingRow({ order, tickOf, busy, onCancel }: PendingProps) {
  const type = order.orderType && order.price !== null ? ORDER_TYPE_COPY[order.orderType].word : null;
  return (
    <tr className="border-b border-rule bg-warning/10">
      <td className="py-2 pr-3">
        <span className="rounded-control bg-warning/20 px-1.5 py-0.5 text-2xs font-bold text-warning">{t('en attente')}</span>
      </td>
      <td className="px-3 py-2">
        <span className={quiet}>—</span>
      </td>
      <td className="px-3 py-2 font-bold">{order.symbol}</td>
      <td className="px-3 py-2">{SIDE_TAG[SIDE_OF[order.action]]}</td>
      <td className={cell}>{formatQty(order.qty)}</td>
      <td className={cell}>
        {order.price === null ? (
          <span title={t("Au marché : il partira à l'ouverture, au cours d'alors")}>{t('au marché')}</span>
        ) : (
          <>
            {type && <span className="text-ink-2">{type} </span>}
            {formatPrice(order.price, tickOf)}
          </>
        )}
      </td>
      {[0, 1, 2, 3].map((i) => (
        // Exit, P&L, fees, R.
        <td key={i} className={cell}>
          <span className={quiet}>—</span>
        </td>
      ))}
      {/* Setup and mistakes, left-aligned under their headings. */}
      {[0, 1].map((i) => (
        <td key={`tag-${i}`} className="px-3 py-2">
          <span className={quiet}>—</span>
        </td>
      ))}
      <td className="w-full py-1 pl-3">
        {order.ownedByDesk ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onCancel(order)}
            aria-label={t('Annuler l’entrée {symbol}', { symbol: order.symbol })}
            title={order.bracket ? t('Annule aussi son stop et son objectif') : undefined}
            className="rounded-control border border-rule px-2 py-1 text-2xs hover:border-set disabled:text-muted"
          >
            {t('Annuler')}
          </button>
        ) : (
          <span className="text-2xs text-muted" title={t("IBKR ne laisse modifier un ordre que depuis l'outil qui l'a passé")}>
            {t('passé hors du poste (TWS)')}
          </span>
        )}
      </td>
    </tr>
  );
}

// A trade on a phone, one line to read at a glance: the stock, its side and size, when; its result and its R at the
// right. Touched, it opens on the rest of the desk's columns, one trade at a time.
function PhoneRow({ tone, symbol, side, qty, when, result, open = false, children }: { open?: boolean; tone: string; symbol: string; side: TradeSummary['side']; qty: number; when: ReactNode; result: ReactNode; children: ReactNode }) {
  return (
    <li className={`border-b border-rule ${tone}`}>
      <details name="trade" open={open} className="group">
        <summary className="touch flex list-none items-center gap-3 px-4 py-2 [&::-webkit-details-marker]:hidden">
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex items-baseline gap-2">
              <b>{symbol}</b>
              <span className="text-2xs text-ink-2">
                {SIDE_TAG[side]} <span className="tabular-nums">{formatQty(qty)}</span>
              </span>
            </span>
            <span className="text-2xs text-muted tabular-nums">{when}</span>
          </span>
          <span className="grid justify-items-end gap-0.5 tabular-nums">{result}</span>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted group-open:rotate-180">
            <path d="M2 4l4 4 4-4" />
          </svg>
        </summary>
        <div className="grid gap-3 px-4 pt-1 pb-4">{children}</div>
      </details>
    </li>
  );
}
const Figure = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center justify-between gap-3">
    <dt className="text-ink-2">{label}</dt>
    <dd className="min-w-0 text-right">{children}</dd>
  </div>
);

type Props = {
  // The stock whose latest trade a phone shows open, when a notification led here.
  opened?: string;
  baseCurrency: ListingCurrency;
  // Its entries still waiting come first; none while the account is not read.
  account: Account | null;
  instruments: readonly Instrument[];
  // The last prices, by stock: the open trades' P&L follows them.
  quotes: Readonly<Record<string, Quote>>;
};

// Every trade on its row, the open ones tinted in the plan's colour, the ones still waiting for their entry above them
// in the warning's: nothing opens under a row, the figures are all.
export function TradesView({ baseCurrency, account, instruments, quotes, opened }: Props) {
  const phone = usePhone();
  const { trades, error, update } = useTrades();
  const [{ setups, mistakes }] = useJournalTags();
  // The trade whose picture is being made.
  const [sharing, setSharing] = useState<TradeSummary | null>(null);
  const { asking, setAsking, busy, cancel, outcome, setOutcome } = useCancelOrder();
  const [order, setOrder] = useState<Order>('recent');
  const [stock, setStock] = useState('');
  const [setupShown, setSetupShown] = useState('');
  if (!trades) return <LoadState error={error} waiting={t('Chargement des trades…')} />;
  const pending = (account?.orders ?? []).filter((order) => order.role === 'entry');
  const tickOf = (symbol: string) => tickOfStock(instruments, symbol);
  // The trader's tags on a trade: shown at once, put back if the engine refuses them.
  const tag = (trade: TradeSummary, change: { setup?: string | null; mistakes?: string[] }) => {
    update({ ...trade, ...change });
    void patchJson<TradeSummary>(`${API.trades}/${encodeURIComponent(trade.id)}`, change).then(update, (failure: unknown) => {
      update(trade);
      setOutcome({ ok: false, message: errorText(failure) });
    });
  };
  const header = <ViewHeader title={t('Trades')}>{t('Tes trades relevés {where}, ceux qui attendent leur entrée compris.', { where: atBroker(account?.simulated) })}</ViewHeader>;
  if (trades.length === 0 && pending.length === 0) {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-6 desk:px-8">
        {header}
        <p className="text-ink-2">{account?.simulated ? t("Aucun trade relevé pour l'instant. Les exécutions de la Simulation arrivent ici seules.") : t("Aucun trade relevé pour l'instant. Les exécutions IBKR arrivent ici seules, y compris celles passées hors du poste.")}</p>
      </div>
    );
  }
  // The open trades on top, whatever the order; then the latest event first, its close or else its open.
  const listed = trades
    .filter((trade) => (stock === '' || trade.symbol === stock) && (setupShown === '' || (setupShown === NO_SETUP ? trade.setup === null : trade.setup === setupShown)))
    .map((trade) => ({ trade, shown: trade.closedAt === null ? { ...trade, pnl: openPnl(trade, account, quotes[trade.symbol]) } : trade }))
    .toSorted(({ shown: a }, { shown: b }) => openFirst(a, b) || ORDERS[order](a, b));
  const priceOf = (order: WorkingOrder) => (order.price === null ? t('au marché') : `${order.orderType ? `${ORDER_TYPE_COPY[order.orderType].word} ` : ''}${formatPrice(order.price, tickOf(order.symbol))}`);
  // The picture of a trade: a closed one, its entry known.
  const pictured = (trade: TradeSummary) => cardFigures(trade, baseCurrency, { amount: false, r: false }) !== null;
  const rows = () => (
    <ul className="-mx-4 border-t border-rule">
      {pending.map((order) => (
        <PhoneRow key={order.id} tone="bg-warning/10" symbol={order.symbol} side={SIDE_OF[order.action]} qty={order.qty} when={<span className="font-bold text-warning">{t('en attente')}</span>} result={<span>{priceOf(order)}</span>}>
          {order.ownedByDesk ? (
            <button type="button" disabled={busy} onClick={() => setAsking(order)} aria-label={t('Annuler l’entrée {symbol}', { symbol: order.symbol })} className="btn btn-secondary">
              {order.bracket ? t('Annuler, avec son stop et son objectif') : t('Annuler')}
            </button>
          ) : (
            <p className="text-2xs text-muted">{t('passé hors du poste (TWS)')}</p>
          )}
        </PhoneRow>
      ))}
      {listed.map(({ trade, shown }) => {
        const open = trade.closedAt === null;
        return (
          <PhoneRow
            key={trade.id}
            open={trade === listed.find((each) => each.trade.symbol === opened)?.trade}
            tone={open ? 'bg-set/10' : ''}
            symbol={trade.symbol}
            side={trade.side}
            qty={trade.qty}
            when={open ? <span className="font-bold text-set">{t('en cours')}</span> : DATE_TIME.format(trade.closedAt!)}
            result={
              <>
                <Pnl trade={shown} currency={baseCurrency} />
                {trade.r !== null && <span className="text-2xs text-ink-2">{formatR(trade.r, true)}</span>}
              </>
            }
          >
            <dl className="grid gap-1.5 tabular-nums">
              <Figure label={t('Ouverture')}>{DATE_TIME.format(trade.openedAt)}</Figure>
              <Figure label={t('Entrée')}>{trade.entryPrice === null ? <span className={quiet}>{t('avant relevé')}</span> : formatQuote(trade.entryPrice)}</Figure>
              {!open && <Figure label={t('Sortie')}>{trade.exitPrice === null ? <span className={quiet}>—</span> : formatQuote(trade.exitPrice)}</Figure>}
              <Figure label={t('Frais')}>
                <Money value={trade.commissions} currency={baseCurrency} />
              </Figure>
              <Figure label={t('Setup')}>
                <SetupCell trade={trade} setups={setups} onChange={(setup) => tag(trade, { setup })} />
              </Figure>
              {!open && (
                <Figure label={t('Erreurs')}>
                  <MistakesCell trade={trade} mistakes={mistakes} onChange={(ids) => tag(trade, { mistakes: ids })} />
                </Figure>
              )}
            </dl>
            {pictured(trade) && (
              <button type="button" onClick={() => setSharing(trade)} className="btn btn-secondary">
                {t('Partager le trade en image')}
              </button>
            )}
          </PhoneRow>
        );
      })}
    </ul>
  );
  return (
    <div className="relative min-h-0 overflow-auto px-4 py-6 max-desk:py-3 desk:px-8">
      {/* The table takes the width it needs: fourteen columns, read side by side. */}
      <div className="mx-auto max-w-7xl">
        {header}
        <div className="mb-3 flex flex-wrap items-center gap-2 text-2xs max-desk:grid max-desk:grid-cols-2 max-desk:[&>*]:px-1 max-desk:[&>:last-child]:col-span-2">
          <select aria-label={t('Valeur')} value={stock} onChange={(event) => setStock(event.target.value)} className="field py-1 text-2xs">
            <option value="">{t('Toutes les valeurs')}</option>
            {[...new Set(trades.map((trade) => trade.symbol))].sort().map((symbol) => (
              <option key={symbol} value={symbol}>
                {symbol}
              </option>
            ))}
          </select>
          <select aria-label={t('Setup')} value={setupShown} onChange={(event) => setSetupShown(event.target.value)} className="field py-1 text-2xs">
            <option value="">{t('Tous les setups')}</option>
            <option value={NO_SETUP}>{t('Sans setup')}</option>
            {setups
              .filter((tag) => !tag.retired || trades.some((trade) => trade.setup === tag.id))
              .map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
          </select>
          <select aria-label={t('Trier par')} value={order} onChange={(event) => setOrder(event.target.value as Order)} className="field py-1 text-2xs">
            <option value="recent">{t('Les plus récents')}</option>
            <option value="symbol">{t('Valeur')}</option>
            <option value="pnl">P&L</option>
            <option value="r">R</option>
          </select>
        </div>
        {phone ? (
          rows()
        ) : (
        <div className="overflow-x-auto">
        <table className="w-full border-collapse whitespace-nowrap">
          <thead className="sticky top-0 bg-night text-2xs text-muted">
            <tr className="border-b border-rule">
              <th className={`${narrow} pl-0 text-left`}>{t('Ouverture')}</th>
              <th className={`${narrow} text-left`}>{t('Fermeture')}</th>
              <th className={`${narrow} text-left`}>{t('Valeur')}</th>
              <th className={`${narrow} text-left`}>{t('Sens')}</th>
              <th className={`${narrow} text-right`}>{t('Quantité')}</th>
              <th className={`${narrow} text-right`}>{t('Entrée')}</th>
              <th className={`${narrow} text-right`}>{t('Sortie')}</th>
              <th className={`${narrow} text-right`}>P&L</th>
              <th className={`${narrow} text-right`} title={t('Commissions IBKR de toutes ses exécutions, déjà déduites du P&L')}>
                {t('Frais')}
              </th>
              <th className={`${narrow} text-right`}>R</th>
              <th className={`${narrow} text-left`}>{t('Setup')}</th>
              <th className={`${narrow} text-left`}>{t('Erreurs')}</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {pending.map((order) => (
              <PendingRow key={order.id} order={order} tickOf={tickOf(order.symbol)} busy={busy} onCancel={setAsking} />
            ))}
            {listed.map(({ trade, shown }) => {
              const open = trade.closedAt === null;
              return (
                <tr key={trade.id} className={`border-b border-rule ${open ? 'bg-set/10' : ''}`}>
                  <td className="py-2 pr-3 tabular-nums text-ink-2">{DATE_TIME.format(trade.openedAt)}</td>
                  <td className="px-3 py-2 tabular-nums text-ink-2">
                    {open ? <span className="rounded-control bg-set/20 px-1.5 py-0.5 text-2xs font-bold text-set">{t('en cours')}</span> : DATE_TIME.format(trade.closedAt!)}
                  </td>
                  <td className="px-3 py-2 font-bold">{trade.symbol}</td>
                  <td className="px-3 py-2">{SIDE_TAG[trade.side]}</td>
                  <td className={cell}>{formatQty(trade.qty)}</td>
                  <td className={cell}>
                    {trade.entryPrice === null ? (
                      <span className={quiet} title={t('Position ouverte avant le relevé des exécutions')}>
                        {t('avant relevé')}
                      </span>
                    ) : (
                      formatQuote(trade.entryPrice)
                    )}
                  </td>
                  <td className={cell}>{trade.exitPrice === null ? <span className={quiet}>—</span> : formatQuote(trade.exitPrice)}</td>
                  <td className={cell}>
                    <Pnl trade={shown} currency={baseCurrency} />
                  </td>
                  <td className={`${cell} text-ink-2`}>
                    <Money value={trade.commissions} currency={baseCurrency} />
                  </td>
                  <td className={cell}>{trade.r === null ? <span className={quiet}>—</span> : formatR(trade.r, true)}</td>
                  <td className="px-3 py-1 text-2xs">
                    <SetupCell trade={trade} setups={setups} onChange={(setup) => tag(trade, { setup })} />
                  </td>
                  <td className="px-3 py-1">
                    {open ? <span className={quiet}>—</span> : <MistakesCell trade={trade} mistakes={mistakes} onChange={(ids) => tag(trade, { mistakes: ids })} />}
                  </td>
                  <td className="w-full py-1 pl-3">
                    {/* A closed trade with its entry known: its picture, seen before it is saved or copied. */}
                    {pictured(trade) && (
                      <button type="button" onClick={() => setSharing(trade)} aria-label={t('Image du trade {symbol}', { symbol: trade.symbol })} title={t('Partager le trade en image')} className={toolClass}>
                        {/* Share: a box and the arrow leaving it, as the systems draw it. */}
                        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M8 10.5V1.8M5 4.6l3-2.8 3 2.8M5.5 7H3.5v7h9V7h-2" />
                        </svg>
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        )}
        {outcome && (
          <p role="status" className={`mt-3 text-2xs ${outcome.ok ? 'text-good-ink' : 'text-critical-ink'}`}>
            {outcome.message}
          </p>
        )}
        <TradeCardDialog trade={sharing} currency={baseCurrency} onClose={() => setSharing(null)} />
        <CancelOrderDialog order={asking} account={account} tickOf={tickOf(asking?.symbol ?? '')} onConfirm={cancel} onClose={() => setAsking(null)} />
      </div>
    </div>
  );
}
