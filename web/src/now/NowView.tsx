import type { ReactNode } from 'react';
import { ORDER_TYPE_COPY } from '../../../shared/copy.ts';
import { t } from '../../../shared/i18n.ts';
import { tickOfStock } from '../../../shared/risk.ts';
import type { Account, Instrument, LimitConfig, Quote, WorkingOrder } from '../../../shared/schemas.ts';
import { formatMoney, formatPct, formatPrice, formatQty, NO_VALUE, orUnknown, SIDE_TAG, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import type { View } from '../shell/views.ts';
import { CancelOrderDialog } from '../ticket/CancelOrderDialog.tsx';
import { useCancelOrder } from '../ticket/use-cancel-order.ts';
import { LoadState, Section } from '../ui.tsx';
import { dayRoom, heldNow, nearLevel, type Held } from './now.ts';

type Props = {
  account: Account | null;
  quotes: Readonly<Record<string, Quote>>;
  instruments: readonly Instrument[];
  limitConfig: LimitConfig;
  // The notes of Hermes not read yet.
  unread: number;
  onChart: (symbol: string) => void;
  // A stop to prepare in the ticket for the shares of a position without one; nothing is sent.
  onStop: (held: Held) => void;
  onView: (view: View) => void;
  // What opens Hermes' voice, when it is on.
  hermes?: ReactNode;
};

// The phone's first screen: where the day stands against its limit, what asks for a look, the positions and the orders
// waiting. Every figure is the account's or the ticket's own rule (now.ts); one unknown is shown missing.
export function NowView({ account, quotes, instruments, limitConfig, unread, onChart, onStop, onView, hermes }: Props) {
  const { asking, setAsking, busy, cancel, outcome } = useCancelOrder();
  if (!account) return <LoadState error={null} waiting={t('Connexion au compte…')} />;
  const held = heldNow(account, quotes);
  const tickOf = (symbol: string) => tickOfStock(instruments, symbol);
  // The entries, and an exit at the market waiting for the open: the exits at a price are on their position's row.
  const waiting = account.orders.filter((order) => order.role === 'entry' || order.price === null);
  const followed = (symbol: string) => instruments.some((i) => i.symbol === symbol);
  return (
    <div className="pb-6">
      <Day account={account} held={held} limitConfig={limitConfig} hermes={hermes} />
      <ToSee account={account} held={held} limitConfig={limitConfig} unread={unread} tickOf={tickOf} followed={followed} onChart={onChart} onStop={onStop} onView={onView} />
      <Section title={t('Positions')}>
        {held.length > 0 ? (
          <ul className="divide-y divide-rule">
            {held.map((each) => (
              <li key={each.position.symbol}>
                <Position held={each} currency={account.baseCurrency} tickOf={tickOf(each.position.symbol)} onChart={followed(each.position.symbol) ? onChart : null} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-2">{account.positionsKnown === false ? t('IBKR n’a pas encore listé tes positions.') : t('Aucune position ouverte.')}</p>
        )}
        <button type="button" onClick={() => onView('trades')} className="touch btn btn-secondary mt-3 w-full">
          {t('Voir tous les trades')}
        </button>
      </Section>
      {(waiting.length > 0 || outcome) && (
        <Section title={t('Ordres en attente')}>
          <ul className="divide-y divide-rule">
            {waiting.map((order) => (
              <Waiting key={order.id} order={order} price={order.price === null ? null : formatPrice(order.price, tickOf(order.symbol))} busy={busy} onCancel={() => setAsking(order)} />
            ))}
          </ul>
          {outcome && (
            <p role="status" className={`mt-2 text-sm ${outcome.ok ? 'text-good-ink' : 'text-critical-ink'}`}>
              {outcome.message}
            </p>
          )}
        </Section>
      )}
      <CancelOrderDialog order={asking} account={account} tickOf={tickOf(asking?.symbol ?? '')} onConfirm={cancel} onClose={() => setAsking(null)} />
    </div>
  );
}

// The day's result, and the loss it may still take: what is lost already in red, what the stops still risk in amber
// beside it, against the limit the trader set.
function Day({ account, held, limitConfig, hermes }: Pick<Props, 'limitConfig' | 'hermes'> & { account: Account; held: Held[] }) {
  const { baseCurrency: currency, dayPnl } = account;
  const money = (value: number) => formatMoney(value, currency);
  const { limit, used, left } = dayRoom(account, limitConfig);
  const atStops = held.reduce((sum, each) => sum + each.atStops, 0);
  const guarded = held.some((each) => each.stops.length > 0);
  const bare = held.filter((each) => each.bare > 0).map((each) => each.position.symbol);
  const share = (value: number) => `${Math.min(100, Math.max(0, (value / limit) * 100))}%`;
  const known = Number.isFinite(left);
  return (
    <section aria-label={t('P&L du jour')} className="grid gap-2 border-b border-rule px-4 pt-4 pb-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-ink-2">{t('P&L du jour')}</h2>
        {Number.isFinite(dayPnl) ? (
          <span className={`text-display font-bold tabular-nums ${signClass(Math.round(dayPnl))}`}>
            <Money value={dayPnl} currency={currency} signed />
          </span>
        ) : (
          <span className="text-display text-muted">{NO_VALUE}</span>
        )}
      </div>
      {known ? (
        <>
          <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-xs bg-raised">
            <span className="bg-critical" style={{ width: share(used) }} />
            {Number.isFinite(atStops) && <span className="bg-warning" style={{ width: share(atStops) }} />}
          </div>
          <p className="text-ink">
            {left > 0
              ? t('Il te reste {left} avant ta limite de perte du jour, fixée à {limit} ({pct} du capital).', { left: money(left), limit: money(limit), pct: formatPct(limitConfig.limits.DAY_LOSS_PCT) })
              : t('Ta limite de perte du jour est atteinte : {limit}, {pct} du capital.', { limit: money(limit), pct: formatPct(limitConfig.limits.DAY_LOSS_PCT) })}
          </p>
        </>
      ) : (
        <p className="text-sm text-ink-2">{t('Le P&L du jour n’est pas encore reçu : ce qu’il te reste avant ta limite ne peut pas être calculé.')}</p>
      )}
      {guarded && (
        <p className={`text-sm ${known && left > 0 && atStops > left ? 'text-warning' : 'text-ink-2'}`}>
          {/* The key of the bar's second part. */}
          {known && Number.isFinite(atStops) && <span aria-hidden="true" className="mr-1.5 inline-block size-2.5 rounded-xs bg-warning" />}
          {!Number.isFinite(atStops)
            ? t('Ce que tes stops risquent encore est inconnu : il manque un cours.')
            : known && left > 0 && atStops > left
              ? t('Si tous tes stops sautent, tu perds encore {amount} au cours actuel : plus que ce qu’il te reste.', { amount: money(atStops) })
              : t('Si tous tes stops sautent, tu perds encore {amount} au cours actuel.', { amount: money(atStops) })}
          {bare.length > 0 && ` ${t('Sans compter {symbols}, sans stop complet.', { symbols: bare.join(', ') })}`}
        </p>
      )}
      <dl className="flex justify-between gap-3 text-sm text-muted">
        <div className="flex gap-1.5">
          <dt>{t('Capital')}</dt>
          <dd className="tabular-nums text-ink">{orUnknown(account.nav, (v) => <Money value={v} currency={currency} />)}</dd>
        </div>
        <div className="flex gap-1.5">
          <dt>{t('Réserve de marge')}</dt>
          <dd className="tabular-nums text-ink">{orUnknown(account.marginCushion * 100, (v) => formatPct(v, 0))}</dd>
        </div>
      </dl>
      {hermes && <div className="pt-1">{hermes}</div>}
    </section>
  );
}

const TONE = { critical: 'bg-critical', warning: 'bg-warning', set: 'bg-set', hermes: 'bg-hermes' } as const;
type Item = { key: string; tone: keyof typeof TONE; title: string; detail: string; action: string | null; onPress: (() => void) | null };

type ToSeeProps = Pick<Props, 'limitConfig' | 'unread' | 'onChart' | 'onStop' | 'onView'> & { account: Account; held: Held[]; tickOf: (symbol: string) => (price: number) => number; followed: (symbol: string) => boolean };

// What asks for a look, the costliest first: the margin, a position without its full stop, a level about to be reached,
// then Hermes' notes. Each leads where it is dealt with. Nothing to see, no section.
function ToSee({ account, held, limitConfig, unread, tickOf, followed, onChart, onStop, onView }: ToSeeProps) {
  const items: Item[] = [];
  const cushion = account.marginCushion * 100;
  const floor = limitConfig.limits.MARGIN_CUSHION_PCT;
  if (cushion < floor) {
    items.push({ key: 'margin', tone: 'critical', title: t('Réserve de marge basse'), detail: t('{cushion}, sous ton minimum de {min}.', { cushion: formatPct(cushion), min: formatPct(floor) }), action: null, onPress: () => onView('analysis') });
  }
  for (const each of held) {
    const { symbol, qty } = each.position;
    if (each.bare === 0) continue;
    const open = followed(symbol);
    items.push({
      key: `bare:${symbol}`,
      tone: 'warning',
      title: each.stops.length === 0 ? t('{symbol} n’a pas de stop', { symbol }) : t('{symbol} n’a pas de stop complet', { symbol }),
      detail: t('{bare} sur {qty} sans protection.', { bare: formatQty(each.bare), qty: formatQty(Math.abs(qty)) }),
      action: open ? t('Préparer un stop') : null,
      onPress: open ? () => onStop(each) : null,
    });
  }
  for (const each of held) {
    const near = nearLevel(each);
    if (!near) continue;
    const { symbol } = each.position;
    const [title, past] =
      near.role === 'stop' ? [t('{symbol} approche de son stop', { symbol }), t('{symbol} a franchi son stop', { symbol })] : [t('{symbol} approche de son objectif', { symbol }), t('{symbol} a franchi son objectif', { symbol })];
    items.push({
      key: `near:${symbol}`,
      tone: near.role === 'stop' ? 'warning' : 'set',
      title: near.pct > 0 ? title : past,
      detail: t('Cours {price}, niveau {level} ({pct} d’écart).', { price: formatPrice(each.price, tickOf(symbol)), level: formatPrice(near.level, tickOf(symbol)), pct: formatPct(Math.abs(near.pct)) }),
      action: null,
      onPress: followed(symbol) ? () => onChart(symbol) : null,
    });
  }
  if (unread > 0) {
    items.push({ key: 'notes', tone: 'hermes', title: t('{count} note de Hermes à lire', { count: unread }), detail: t('Dans le journal.'), action: null, onPress: () => onView('journal') });
  }
  if (items.length === 0) return null;
  return (
    <Section title={t('À regarder')}>
      <ul className="divide-y divide-rule">
        {items.map(({ key, tone, title, detail, action, onPress }) => (
          <li key={key}>
            <Row onPress={onPress} className="grid min-h-15 w-full grid-cols-[4px_minmax(0,1fr)_auto] items-center gap-3 py-2.5 text-left">
              <span aria-hidden="true" className={`self-stretch rounded-xs ${TONE[tone]}`} />
              <span className="grid">
                <b className="text-ink">{title}</b>
                <span className="text-sm text-ink-2">{detail}</span>
              </span>
              {action ? <span className="btn btn-secondary btn-sm">{action}</span> : onPress && <Chevron />}
            </Row>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// A row that leads somewhere, or only says: a stock the desk does not follow has no chart to open.
const Row = ({ onPress, className, children }: { onPress: (() => void) | null; className: string; children: ReactNode }) =>
  onPress ? (
    <button type="button" onClick={onPress} className={className}>
      {children}
    </button>
  ) : (
    <div className={className}>{children}</div>
  );

const Chevron = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-muted">
    <path d="M8 5l5 5-5 5" />
  </svg>
);

function Position({ held, currency, tickOf, onChart }: { held: Held; currency: Account['baseCurrency']; tickOf: (price: number) => number; onChart: ((symbol: string) => void) | null }) {
  const { position, pnl } = held;
  return (
    <Row onPress={onChart && (() => onChart(position.symbol))} className="block w-full py-3 text-left">
      <span className="flex items-baseline gap-2">
        <b className="text-ink">{position.symbol}</b>
        <span className="text-sm text-ink-2">
          {SIDE_TAG[position.qty > 0 ? 'LONG' : 'SHORT']} {formatQty(Math.abs(position.qty))}
        </span>
        {Number.isFinite(pnl) ? (
          <b className={`ml-auto tabular-nums ${signClass(Math.round(pnl))}`}>
            <Money value={pnl} currency={currency} signed />
          </b>
        ) : (
          <span className="ml-auto text-muted">{NO_VALUE}</span>
        )}
      </span>
      <Rail held={held} tickOf={tickOf} />
    </Row>
  );
}

// Where the price stands between the position's stop and its target: red up to the entry, green past it, the entry
// marked. Without a target the price stands in the middle: the rail then says only how far the stop is.
function Rail({ held: { position, price, stops, targets }, tickOf }: { held: Held; tickOf: (price: number) => number }) {
  const [stop] = stops;
  const [target] = targets;
  const said = (value: number) => (Number.isFinite(value) ? formatPrice(value, tickOf) : NO_VALUE);
  const end = target ?? 2 * price - (stop ?? Number.NaN);
  const at = (value: number) => `${Math.min(100, Math.max(0, ((value - stop!) / (end - stop!)) * 100))}%`;
  const drawn = stop !== undefined && Number.isFinite(end) && end !== stop;
  return (
    <span className="mt-2 grid gap-1">
      {drawn && (
        <span aria-hidden="true" className="relative block h-5">
          <span
            className="absolute inset-x-0 top-1.5 h-1.5 rounded-xs opacity-70"
            style={{ background: `linear-gradient(90deg, var(--color-critical) 0 ${at(position.avgCost)}, var(--color-good) ${at(position.avgCost)} 100%)` }}
          />
          <span className="absolute top-0.5 h-3.5 w-0.5 bg-set" style={{ left: at(position.avgCost) }} />
          <svg viewBox="0 0 20 20" className="absolute top-1 size-4 -translate-x-1/2 fill-ink stroke-night stroke-2 [paint-order:stroke]" style={{ left: at(price) }}>
            <path d="M10 3 L18 18 H2z" />
          </svg>
        </span>
      )}
      <span className="grid grid-cols-3 text-2xs tabular-nums text-muted">
        <span className={stop === undefined ? 'text-warning' : ''}>{stop === undefined ? t('sans stop') : t('stop {price}', { price: said(stop) })}</span>
        <span className="text-center text-ink">{t('cours {price}', { price: said(price) })}</span>
        <span className="text-right">{target === undefined ? t('sans objectif') : t('objectif {price}', { price: said(target) })}</span>
      </span>
    </span>
  );
}

function Waiting({ order, price, busy, onCancel }: { order: WorkingOrder; price: string | null; busy: boolean; onCancel: () => void }) {
  return (
    <li className="flex min-h-14 items-center justify-between gap-3 py-1.5">
      <span className="grid">
        <b className="text-ink">{order.symbol}</b>
        <span className="text-sm text-ink-2">
          {order.action === 'BUY' ? t('Achat') : t('Vente')} {formatQty(order.qty)}, {price === null ? t('au marché') : [order.orderType && ORDER_TYPE_COPY[order.orderType].word, price].filter(Boolean).join(' ')}
        </span>
      </span>
      {order.ownedByDesk ? (
        <button type="button" disabled={busy} onClick={onCancel} aria-label={t('Annuler l’ordre {symbol}', { symbol: order.symbol })} className="touch btn btn-secondary">
          {t('Annuler')}
        </button>
      ) : (
        <span className="text-right text-2xs text-muted">{t('passé hors du poste (TWS)')}</span>
      )}
    </li>
  );
}
