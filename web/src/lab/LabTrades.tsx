import { useState, type ReactNode } from 'react';
import { ORDER_TYPE_COPY } from '../../../shared/copy.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import type { LabExitReason, LabLevelSource, LabRun, LabTrade, LabTradeStep } from '../../../shared/lab.ts';
import { blindSource, realTime } from '../../../shared/lab-universe.ts';
import { fxRate } from '../../../shared/risk.ts';
// The shared formatter, never masked: the lab's amounts are simulated.
import { formatFixed, formatMoney } from '../../../shared/format.ts';
import { Block, dash } from '../analysis/performance-pieces.tsx';
import { formatPct, formatQty, formatQuote, formatR, SIDE_TAG, signClass } from '../format.ts';
import { Markdown } from '../Markdown.tsx';
import { Money } from '../Money.tsx';
import { Dialog, Segmented } from '../ui.tsx';
import { LabChart } from './LabChart.tsx';
import { DAY } from './LabJournal.tsx';
import { HELD_HOW, sessionsText, type SessionCounter } from './sessions.ts';

// A blind run's prices are its own, rescaled: said wherever they sit beside a real name.
export const BLIND_PRICES = msg('Prix du run aveugle, ramenés à 100 au départ : pas les cours réels.');
// A blind run's alias with the real stock behind it, for the trader's eyes; Hermes sees the alias only.
export const shownSymbol = (symbol: string) => {
  const real = blindSource(symbol);
  return real ? `${symbol} (${real})` : symbol;
};

const REBUILT_HOW: Record<Exclude<LabLevelSource, 'placed'>, string> = translated({
  risk: msg('Reconstitué : un ordre passé avant le 12 déc. 2026, en temps réel et quelle que soit l’horloge du run, ne gardait pas son stop. Retrouvé du risque que le garde a mesuré à l’ordre, en % de la NAV de cette séance, pour sa taille, depuis son prix d’entrée (la dernière clôture pour un ordre au marché).'),
  order: msg('Reconstitué : ni ce niveau ni le risque mesuré ne sont gardés avec l’ordre. C’est le dernier prix de l’ordre lui-même : s’il a été déplacé, ce n’est pas celui du départ.'),
});
const EXIT_COPY: Record<LabExitReason, { label: string; title: string }> = translated({
  stop: { label: msg('Stop'), title: msg('Sorti par son ordre stop.') },
  target: { label: msg('Objectif'), title: msg('Sorti par son ordre objectif, une limite.') },
  closed: { label: msg('Clôturé'), title: msg('Clôturé par Hermes : un ordre au marché qu’il a envoyé.') },
  open: { label: msg('Ouvert'), title: msg('Encore ouvert à l’horloge.') },
  runEnded: { label: msg('Fin du run'), title: msg('Encore ouvert quand le run s’est terminé : le labo ne clôture pas une position à la fin.') },
});
// The plan's colours, as on the ticket and the chart: the stop red, the target green, what is still open cyan.
const EXIT_CLASS: Record<LabExitReason, string> = { stop: 'border-critical text-critical-ink', target: 'border-good text-good-ink', closed: 'border-rule-strong text-ink-2', open: 'border-set text-set', runEnded: 'border-rule-strong text-muted' };
const MISSING = translated({
  stop: msg('Ni le stop de l’ordre, ni le risque mesuré, ni l’ordre stop ne sont gardés pour ce trade.'),
  risk: msg('Le garde n’a pas laissé de mesure du risque pour cet ordre.'),
  plan: msg('L’ordre d’entrée de ce trade n’est pas dans le registre : ni plan, ni thèse.'),
  nav: msg('Aucune valeur du compte relevée à cette séance.'),
  excursion: msg('Aucune bougie du run entre l’entrée et la sortie, ou une entrée inconnue.'),
});
// Two R for one exit: the plan's from prices alone, the result's net of commissions. Said wherever both are shown.
const R_BASIS = msg('R du schéma : distance de prix ; résultat : net des commissions.');
const DATES_HOW = msg('Les dates sont celles des séances : une exécution, la séance où elle a lieu ; un ordre passé, déplacé ou annulé, la séance dont Hermes lisait la clôture : il agit au plus tôt à la suivante.');
const EXCURSION_HOW = msg('Sur les bougies journalières du run, de celle de l’entrée à celle de la sortie comprises, depuis le prix d’entrée moyen : le plus bas et le plus haut atteints. Une bougie compte entière, avant l’exécution comme après : l’ordre des prix dans la journée n’est pas connu.');
const TABS = ['detail', 'chart'] as const;
type Tab = (typeof TABS)[number];

const day = (run: LabRun, at: number) => DAY.format(realTime(run, at));
const reward = (plan: { reference: number | null; stop: number | null; target: number | null }) =>
  plan.reference !== null && plan.stop !== null && plan.target !== null && plan.reference !== plan.stop ? Math.abs(plan.target - plan.reference) / Math.abs(plan.reference - plan.stop) : null;

// The mark of a value rebuilt after the fact, saying how in its title; written out in full in the trade's plan.
// `before`: ahead of the figure, which stays aligned with those of its column.
export function Rebuilt({ source, before = false }: { source: LabLevelSource | null; before?: boolean }) {
  if (source === null || source === 'placed') return null;
  return (
    <abbr title={REBUILT_HOW[source]} className={`${before ? 'mr-1.5' : 'ml-1'} cursor-help rounded-control border border-dashed border-warning px-1 align-baseline text-2xs text-warning no-underline`}>
      {t('reconstitué')}
    </abbr>
  );
}

// A value the records do not hold: a dash, and why in its title (written beside it where there is room).
const Missing = ({ reason, said = false }: { reason: string; said?: boolean }) => (
  <span title={reason}>
    {dash}
    {said && <span className="ml-2 text-2xs text-muted">{reason}</span>}
  </span>
);

export const ExitTag = ({ reason }: { reason: LabExitReason }) => (
  <span title={EXIT_COPY[reason].title} className={`inline-block rounded-control border px-1.5 leading-5 whitespace-nowrap text-2xs ${EXIT_CLASS[reason]}`}>
    {EXIT_COPY[reason].label}
  </span>
);

// The run's trades, the latest first: what each was planned at (its stop, its risk), how it ended, what it made. A row
// opens the trade in full.
export function TradesBlock({ run, trades, sessions }: { run: LabRun; trades: LabTrade[] | null; sessions: SessionCounter }) {
  const [open, setOpen] = useState<{ id: string; tab: Tab } | null>(null);
  const shown = trades?.find((trade) => trade.id === open?.id) ?? null;
  const priceHead = (label: string, blindLabel: string) => (
    <th className="py-1 pr-3 text-right font-normal" title={run.blind ? t(BLIND_PRICES) : undefined}>
      {run.blind ? blindLabel : label}
    </th>
  );
  return (
    <Block id="lab-trades" title={t('Trades')} lead={t('Chaque trade du registre, avec le plan de son entrée et la raison de sa sortie. Une ligne s’ouvre sur le trade entier : son plan, sa gestion, sa sortie, son graphique.')}>
      {!trades || trades.length === 0 ? (
        <p className="text-ink-2">{t('Aucun trade pour l’instant.')}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-2xs tabular-nums">
            <thead className="text-left text-muted">
              <tr>
                <th className="py-1 pr-3 font-normal">{t('Ouvert')}</th>
                <th className="py-1 pr-3 font-normal">{t('Valeur')}</th>
                <th className="py-1 pr-3 font-normal">{t('Sens')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Qté')}</th>
                {priceHead(t('Entrée'), t('Entrée (prix du run)'))}
                {priceHead(t('Stop initial'), t('Stop initial (prix du run)'))}
                <th className="py-1 pr-3 text-right font-normal" title={t('Le risque au stop prévu, en % de la NAV, tel que le garde du labo l’a mesuré quand l’ordre a été passé.')}>
                  {t('Risque')}
                </th>
                {priceHead(t('Sortie'), t('Sortie (prix du run)'))}
                <th className="py-1 pr-3 font-normal">{t('Raison')}</th>
                <th className="py-1 pr-3 text-right font-normal" title={t(HELD_HOW)}>
                  {t('Durée')}
                </th>
                <th className="py-1 pr-3 text-right font-normal">{t('P&L')}</th>
                <th className="py-1 pr-3 text-right font-normal" title={t(R_BASIS)}>
                  R
                </th>
                <th className="py-1 font-normal">
                  <span className="sr-only">{t('Graphique')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {trades
                .toSorted((a, b) => b.openedAt - a.openedAt)
                .map((trade) => (
                  <tr key={trade.id} onClick={() => setOpen({ id: trade.id, tab: 'detail' })} className={`cursor-pointer border-t border-rule hover:bg-raised ${trade.closedAt === null ? 'bg-set/5' : ''}`}>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{day(run, trade.openedAt)}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      <button type="button" onClick={(event) => (event.stopPropagation(), setOpen({ id: trade.id, tab: 'detail' }))} className="font-bold text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-set">
                        {shownSymbol(trade.symbol)}
                      </button>
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{SIDE_TAG[trade.side]}</td>
                    <td className="py-1.5 pr-3 text-right">{formatQty(trade.qty)}</td>
                    <td className="py-1.5 pr-3 text-right">{trade.entryPrice === null ? dash : formatQuote(trade.entryPrice)}</td>
                    <td className="py-1.5 pr-3 text-right whitespace-nowrap">
                      <Rebuilt source={trade.plan?.stopSource ?? null} before />
                      {trade.plan?.stop == null ? <Missing reason={trade.plan ? MISSING.stop : MISSING.plan} /> : formatQuote(trade.plan.stop)}
                    </td>
                    <td className="py-1.5 pr-3 text-right">{trade.plan?.riskPct == null ? <Missing reason={trade.plan ? MISSING.risk : MISSING.plan} /> : formatPct(trade.plan.riskPct, 2)}</td>
                    <td className="py-1.5 pr-3 text-right">{trade.exitPrice === null ? dash : formatQuote(trade.exitPrice)}</td>
                    <td className="py-1.5 pr-3">
                      <ExitTag reason={trade.exit} />
                    </td>
                    <td className="py-1.5 pr-3 text-right whitespace-nowrap">{sessionsText(sessions(trade.openedAt, trade.closedAt ?? run.clock))}</td>
                    <td className={`py-1.5 pr-3 text-right whitespace-nowrap ${signClass(trade.pnl)}`}>{trade.pnl === null ? dash : <Money value={trade.pnl} currency={run.baseCurrency} signed />}</td>
                    <td className={`py-1.5 pr-3 text-right whitespace-nowrap ${signClass(trade.r)}`}>{trade.r === null ? dash : formatR(trade.r, true)}</td>
                    <td className="py-1.5 text-right">
                      <button type="button" aria-label={t('Graphique du trade {symbol}', { symbol: shownSymbol(trade.symbol) })} title={t('Le trade sur son graphique')} onClick={(event) => (event.stopPropagation(), setOpen({ id: trade.id, tab: 'chart' }))} className="btn btn-ghost btn-sm px-1.5">
                        <ChartIcon />
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
      <TradeDialog run={run} trade={shown} tab={open?.tab ?? 'detail'} onTab={(tab) => setOpen((current) => current && { ...current, tab })} onClose={() => setOpen(null)} sessions={sessions} />
    </Block>
  );
}

const ChartIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M3 2v10M3 4h-1.5M3 10h1.5M7.5 3v8M7.5 5h-1.5M7.5 9h1.5M12 1.5v9M12 3h-1.5M12 8h1.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

// A trade in full: its plan, its management, its exit and its result, then the trade on its chart.
function TradeDialog({ run, trade, tab, onTab, onClose, sessions }: { run: LabRun; trade: LabTrade | null; tab: Tab; onTab: (tab: Tab) => void; onClose: () => void; sessions: SessionCounter }) {
  return (
    <Dialog open={trade !== null} label={trade ? t('Trade {symbol}', { symbol: shownSymbol(trade.symbol) }) : t('Trade')} onClose={onClose} className="mt-[4vh] max-h-[92vh] max-desk:max-h-[calc(92dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] w-[min(1100px,calc(100vw-16px))] overflow-y-auto">
      {trade && (
        <div className="grid gap-5 p-4 sm:p-6">
          <header className="grid gap-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <h2 className="text-figure font-bold text-ink">{shownSymbol(trade.symbol)}</h2>
              <span className="text-ink-2">{SIDE_TAG[trade.side]}</span>
              <ExitTag reason={trade.exit} />
              {trade.pnl !== null && (
                <span className={`text-figure tabular-nums ${signClass(trade.pnl)}`}>
                  <Money value={trade.pnl} currency={run.baseCurrency} signed />
                </span>
              )}
              {trade.r !== null && <span className={`text-figure tabular-nums ${signClass(trade.r)}`}>{formatR(trade.r, true)}</span>}
              <button type="button" onClick={onClose} aria-label={t('Fermer')} className="btn btn-ghost ml-auto px-2">
                ✕
              </button>
            </div>
            <p className="text-2xs text-ink-2 tabular-nums">
              {trade.plan && `${trade.plan.setup} · ${t('stratégie v{version}', { version: trade.plan.strategyVersion })} · `}
              {day(run, trade.openedAt)} → {trade.closedAt === null ? t('ouvert') : day(run, trade.closedAt)} · {sessionsText(sessions(trade.openedAt, trade.closedAt ?? run.clock))}
            </p>
            {run.blind && <p className="text-2xs text-muted">{t(BLIND_PRICES)}</p>}
            <Segmented label={t('Vue du trade')} options={[{ value: 'detail', label: t('Le trade en entier') }, { value: 'chart', label: t('Sur son graphique') }]} value={tab} onChange={onTab} size="sm" className="w-fit" />
          </header>
          {tab === 'detail' ? <TradeDetail run={run} trade={trade} /> : <TradeChart run={run} trade={trade} />}
        </div>
      )}
    </Dialog>
  );
}

const Section = ({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) => (
  <section className={`grid content-start gap-3 ${className}`}>
    <h3 className="text-2xs font-bold tracking-wide text-muted uppercase">{title}</h3>
    {children}
  </section>
);

// A line of a figure: what it is, its value, and how it is had, smaller.
const Row = ({ label, value, how }: { label: string; value: ReactNode; how?: ReactNode }) => (
  <div className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 border-t border-rule py-1.5 text-2xs">
    <span className="text-muted">{label}</span>
    <span className="text-ink tabular-nums">
      {value}
      {how && <span className="mt-0.5 block text-ink-2">{how}</span>}
    </span>
  </div>
);

export function TradeDetail({ run, trade }: { run: LabRun; trade: LabTrade }) {
  const { plan } = trade;
  return (
    <div className="grid gap-x-8 gap-y-7 lg:grid-cols-2">
      <Section title={t('Plan à l’entrée')}>{plan ? <PlanPart run={run} trade={trade} plan={plan} /> : <Missing reason={MISSING.plan} said />}</Section>
      <Section title={t('Gestion')}>
        <Timeline run={run} trade={trade} />
      </Section>
      <Section title={t('Sortie et résultat')} className="lg:col-span-2">
        <ResultPart run={run} trade={trade} />
      </Section>
    </div>
  );
}

function PlanPart({ run, trade, plan }: { run: LabRun; trade: LabTrade; plan: NonNullable<LabTrade['plan']> }) {
  const currency = run.baseCurrency;
  const fx = fxRate(run.fxToBase, trade.currency);
  const perShare = plan.reference !== null && plan.stop !== null ? Math.abs(plan.reference - plan.stop) : null;
  // The size as the guard computes it from the risk asked: shown only when it gives back the shares the order kept.
  const sized = plan.riskAsked !== null && plan.nav !== null && perShare !== null && fx > 0 ? Math.floor((plan.nav * plan.riskAsked) / 100 / (perShare * fx)) : null;
  const ratio = reward(plan);
  const rebuilt = [plan.stopSource, plan.targetSource].filter((source): source is 'risk' | 'order' => source === 'risk' || source === 'order');
  return (
    <div className="grid gap-4">
      <Ladder trade={trade} />
      <div>
        <Row
          label={t('Ordre d’entrée')}
          value={plan.entry === null ? t('{type}, à l’ouverture suivante', { type: ORDER_TYPE_COPY[plan.orderType].label }) : `${ORDER_TYPE_COPY[plan.orderType].label} ${formatQuote(plan.entry)}`}
          how={`${day(run, plan.placedAt)}${plan.entry === null && plan.reference !== null ? ` · ${t('risque mesuré depuis la dernière clôture, {price}', { price: formatQuote(plan.reference) })}` : ''}`}
        />
        <Row
          label={t('Stop initial')}
          value={
            plan.stop === null ? (
              <Missing reason={MISSING.stop} said />
            ) : (
              <>
                <span className="text-critical-ink">{formatQuote(plan.stop)}</span>
                <Rebuilt source={plan.stopSource} />
              </>
            )
          }
          how={perShare !== null && plan.reference !== null ? t('{distance} de l’entrée, {pct}', { distance: formatQuote(perShare), pct: formatPct((perShare / plan.reference) * 100, 2) }) : undefined}
        />
        <Row
          label={t('Objectif initial')}
          value={
            plan.target === null ? (
              <Missing reason={t('Aucun objectif gardé pour cet ordre.')} said />
            ) : (
              <>
                <span className="text-good-ink">{formatQuote(plan.target)}</span>
                <Rebuilt source={plan.targetSource} />
              </>
            )
          }
          how={ratio !== null ? t('à {r} du risque', { r: formatR(ratio) }) : undefined}
        />
        <Row
          label={t('Risque prévu')}
          value={plan.riskPct === null ? <Missing reason={MISSING.risk} said /> : plan.nav === null ? t('{pct} de la NAV', { pct: formatPct(plan.riskPct, 2) }) : t('{pct} de la NAV, soit {amount}', { pct: formatPct(plan.riskPct, 2), amount: formatMoney((plan.riskPct * plan.nav) / 100, currency) })}
          how={
            <>
              {plan.nav === null ? <Missing reason={MISSING.nav} said /> : t('NAV à l’ordre : {nav}', { nav: formatMoney(plan.nav, currency) })}
              {plan.riskLimit !== null && ` · ${t('limite {pct}', { pct: formatPct(plan.riskLimit, 2) })}`}
              {` · ${t('mesuré par le garde du labo quand l’ordre a été passé')}`}
            </>
          }
        />
        <Row
          label={t('Taille')}
          value={t('{count} action', { count: plan.qty })}
          how={
            plan.riskAsked === null
              ? t('Donnée en actions par Hermes : le risque en découle.')
              : sized === plan.qty
                ? t('⌊ {risk} × {nav} ÷ {perShare} ⌋ = {qty} : le risque demandé, sur la NAV, divisé par le risque d’une action, arrondi en dessous.', { risk: formatPct(plan.riskAsked, 2), nav: formatMoney(plan.nav!, currency), perShare: fx === 1 ? formatQuote(perShare!) : `(${formatQuote(perShare!)} × ${formatFixed(fx, 4)})`, qty: plan.qty })
                : t('Risque demandé : {risk} de la NAV ; la taille est celle que l’ordre a gardée.', { risk: formatPct(plan.riskAsked, 2) })
          }
        />
      </div>
      {rebuilt.length > 0 && (
        <p className="border-l-2 border-dashed border-warning pl-3 text-2xs text-ink-2">
          {[...new Set(rebuilt)].map((source) => (
            <span key={source} className="block">
              {REBUILT_HOW[source]}
            </span>
          ))}
        </p>
      )}
      <div className="grid gap-2 text-2xs">
        <p className="max-w-prose text-ink">
          <span className="text-muted">{t('Thèse')} · </span>
          {plan.thesis}
        </p>
        <p className="max-w-prose text-ink-2">
          <span className="text-muted">{t('Invalidation')} · </span>
          {plan.invalidation}
        </p>
      </div>
    </div>
  );
}

// The trade on one vertical scale: the plan's levels in their colours, the range the price went through while it was
// held, and where it left. Distances from the entry in percent and in R.
function Ladder({ trade }: { trade: LabTrade }) {
  const { plan } = trade;
  const entry = trade.entryPrice ?? plan?.reference ?? null;
  if (!plan || entry === null) return null;
  const finalStop = trade.steps.findLast((step): step is Extract<LabTradeStep, { kind: 'change' }> => step.kind === 'change' && step.role === 'stop' && step.change === 'price')?.after ?? null;
  const unit = plan.stop !== null ? Math.abs(entry - plan.stop) : null;
  const range = trade.excursion && (trade.side === 'LONG' ? { low: entry - trade.excursion.adverse, high: entry + trade.excursion.favourable } : { low: entry - trade.excursion.favourable, high: entry + trade.excursion.adverse });
  type Mark = { key: string; price: number; label: string; className: string; line: string };
  const marks: Mark[] = [
    ...(plan.target !== null ? [{ key: 'target', price: plan.target, label: t('Objectif'), className: 'text-good-ink', line: 'border-good' }] : []),
    { key: 'entry', price: entry, label: t('Entrée'), className: 'text-set', line: 'border-set' },
    ...(plan.stop !== null ? [{ key: 'stop', price: plan.stop, label: t('Stop initial'), className: 'text-critical-ink', line: 'border-critical' }] : []),
    ...(finalStop !== null && finalStop !== plan.stop ? [{ key: 'stop-final', price: finalStop, label: t('Dernier stop'), className: 'text-critical-ink', line: 'border-critical border-dashed' }] : []),
    ...(trade.exitPrice !== null ? [{ key: 'exit', price: trade.exitPrice, label: trade.steps.filter((step) => step.kind === 'fill' && step.role !== 'entry').length > 1 ? t('Sortie moyenne') : t('Sortie'), className: signClass(trade.pnl), line: trade.pnl !== null && trade.pnl < 0 ? 'border-critical-ink' : 'border-good-ink' }] : []),
  ];
  const prices = [...marks.map((mark) => mark.price), ...(range ? [range.low, range.high] : [])];
  const top = Math.max(...prices);
  const bottom = Math.min(...prices);
  const pad = (top - bottom) * 0.08 || entry * 0.01;
  const at = (price: number) => ((top + pad - price) / (top - bottom + 2 * pad)) * 100;
  // Labels kept apart when their prices are close: pushed down in order, then back up inside the box.
  const HEIGHT = 200;
  const GAP = 17;
  const placed = marks.toSorted((a, b) => b.price - a.price).map((mark) => ({ ...mark, y: (at(mark.price) / 100) * HEIGHT }));
  for (let i = 1; i < placed.length; i++) placed[i]!.y = Math.max(placed[i]!.y, placed[i - 1]!.y + GAP);
  for (let i = placed.length - 1; i >= 0; i--) placed[i]!.y = Math.min(placed[i]!.y, HEIGHT - 8 - (placed.length - 1 - i) * GAP);
  const distance = (price: number) => {
    const pct = ((price - entry) / entry) * 100 * (trade.side === 'LONG' ? 1 : -1);
    return `${formatPct(pct, 1, true)}${unit ? ` · ${formatR(((price - entry) / unit) * (trade.side === 'LONG' ? 1 : -1), true)}` : ''}`;
  };
  return (
    <figure className="grid gap-1.5" aria-label={t('Le plan et le chemin du prix sur une même échelle')}>
      <div className="relative grid grid-cols-[3.5rem_1fr] rounded-control border border-rule bg-night/40" style={{ height: HEIGHT }}>
        <div className="relative">
          {range && (
            <div
              title={t('Du plus bas au plus haut des bougies tenues')}
              className="absolute left-1/2 w-2.5 -translate-x-1/2 rounded-full bg-rule-strong/70"
              style={{ top: `${at(range.high)}%`, height: `${Math.max(1, at(range.low) - at(range.high))}%` }}
            />
          )}
        </div>
        <div className="relative">
          {marks.map((mark) => (
            <div key={mark.key} className={`absolute -left-14 right-0 border-t ${mark.line}`} style={{ top: `${at(mark.price)}%` }} />
          ))}
          {placed.map((mark) => (
            <div key={mark.key} className={`absolute right-2 left-2 flex -translate-y-1/2 items-baseline justify-between gap-2 text-2xs whitespace-nowrap tabular-nums ${mark.className}`} style={{ top: mark.y }}>
              <span className="truncate rounded-control bg-panel px-1">{mark.label}</span>
              <span className="rounded-control bg-panel px-1">
                {formatQuote(mark.price)}
                {mark.key !== 'entry' && <span className="ml-2 text-muted max-sm:hidden">{distance(mark.price)}</span>}
              </span>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="text-2xs text-muted">
        {range && `${t('La barre grise : du plus bas au plus haut des bougies tenues ({bars}).', { bars: t('{count} bougie', { count: trade.excursion!.bars }) })} `}
        {t(R_BASIS)}
      </figcaption>
    </figure>
  );
}

const DOT: Record<string, string> = { set: 'bg-set border-set', critical: 'bg-critical border-critical', good: 'bg-good border-good', ink: 'bg-ink-2 border-ink-2', muted: 'bg-panel border-muted' };

// What happened to the trade, step by step, from its orders, their fills and Hermes' changes.
function Timeline({ run, trade }: { run: LabRun; trade: LabTrade }) {
  const long = trade.side === 'LONG';
  const action = (role: 'entry' | 'exit') => (role === 'entry' ? (long ? t('achat') : t('vente à découvert')) : long ? t('vente') : t('rachat'));
  const levelName = (role: string) => (role === 'stop' ? t('Stop') : role === 'target' ? t('Objectif') : t('Entrée'));
  const line = (step: LabTradeStep): { tone: keyof typeof DOT; text: ReactNode } => {
    switch (step.kind) {
      case 'placed':
        return {
          tone: 'set',
          text: (
            <>
              {step === trade.steps.find((each) => each.kind === 'placed') ? t('Ordre d’entrée') : t('Ajout : ordre d’entrée')} {step.price === null ? ORDER_TYPE_COPY[step.orderType].word : `${ORDER_TYPE_COPY[step.orderType].word} ${formatQuote(step.price)}`}, {t('{count} action', { count: step.qty })}
              {step.stop !== null && (
                <>
                  {' · '}
                  {t('stop')} <span className="text-critical-ink">{formatQuote(step.stop)}</span>
                  <Rebuilt source={step.stopSource} />
                </>
              )}
              {step.target !== null && (
                <>
                  {' · '}
                  {t('objectif')} <span className="text-good-ink">{formatQuote(step.target)}</span>
                  <Rebuilt source={step.targetSource} />
                </>
              )}
            </>
          ),
        };
      case 'fill': {
        const exit = step.role !== 'entry';
        const what = !exit ? (step.add ? t('Ajout exécuté') : t('Entrée exécutée')) : step.close ? t('Clôture exécutée à l’ouverture') : step.role === 'stop' ? (step.partial ? t('Stop touché, sortie partielle') : t('Stop touché')) : step.partial ? t('Objectif atteint, sortie partielle') : t('Objectif atteint');
        const extra = [
          step.gap ? (step.orderType === 'STP' ? t('ouverture au-delà du stop {price} : exécuté à l’ouverture', { price: formatQuote(step.orderPrice!) }) : t('ouverture au-delà de la limite {price} : exécuté à l’ouverture, mieux', { price: formatQuote(step.orderPrice!) })) : null,
          step.slippage > 0 ? t('glissement {amount} par action', { amount: formatQuote(step.slippage) }) : null,
          step.commission > 0 ? t('commission {amount}', { amount: formatMoney(step.commission, run.baseCurrency) }) : null,
        ].filter(Boolean);
        return {
          tone: !exit ? 'set' : step.role === 'stop' ? 'critical' : step.close ? 'ink' : 'good',
          text: (
            <>
              <span className="font-bold">{what}</span> : {action(exit ? 'exit' : 'entry')} {formatQty(step.qty)} {t('à')} {formatQuote(step.price)}
              {extra.length > 0 && <span className="block text-ink-2">{extra.join(' · ')}</span>}
            </>
          ),
        };
      }
      case 'change':
        return {
          tone: step.at === null ? 'muted' : step.role === 'stop' ? 'critical' : step.role === 'target' ? 'good' : 'set',
          text:
            step.change === 'cancel' ? (
              t('{level} annulé par Hermes', { level: levelName(step.role) })
            ) : (
              <>
                {step.change === 'price' ? t('{level} déplacé', { level: levelName(step.role) }) : t('{level} : taille changée', { level: levelName(step.role) })} :{' '}
                {step.before === null ? dash : step.change === 'qty' ? formatQty(step.before) : formatQuote(step.before)}
                {step.rebuilt && <Rebuilt source="risk" />} → <span className="font-bold">{step.after === null ? dash : step.change === 'qty' ? formatQty(step.after) : formatQuote(step.after)}</span>
                {step.at === null && <span className="block text-muted">{t('Date non enregistrée : le registre ne garde que le prix d’arrivée.')}</span>}
              </>
            ),
        };
      case 'close':
        return { tone: 'ink', text: t('Hermes demande la clôture au marché, à l’ouverture suivante') };
    }
  };
  return (
    <div className="grid gap-3">
      <ol className="relative grid gap-0 border-l border-rule pl-0">
        {trade.steps.map((step, i) => {
          const { tone, text } = line(step);
          return (
            <li key={i} className="relative grid grid-cols-[6.5rem_1fr] gap-x-3 py-1.5 pl-4 text-2xs">
              <span aria-hidden="true" className={`absolute top-2.5 -left-[5px] size-[9px] rounded-full border ${DOT[tone]} ${step.kind === 'change' && step.at === null ? 'border-dashed' : ''}`} />
              <span className="text-muted tabular-nums">{step.at === null ? t('date inconnue') : day(run, step.at)}</span>
              <span className="text-ink">{text}</span>
            </li>
          );
        })}
        {trade.closedAt === null && (
          <li className="relative grid grid-cols-[6.5rem_1fr] gap-x-3 py-1.5 pl-4 text-2xs">
            <span aria-hidden="true" className="absolute top-2.5 -left-[5px] size-[9px] rounded-full border border-set bg-panel" />
            <span className="text-muted tabular-nums">{day(run, run.clock)}</span>
            <span className="text-ink-2">{trade.exit === 'runEnded' ? t('Fin du run, position encore ouverte.') : t('Horloge du run : position encore ouverte.')}</span>
          </li>
        )}
      </ol>
      <p className="text-2xs text-muted">
        {trade.changesFrom === null
          ? t('Chaque déplacement et chaque annulation de Hermes est gardé avec sa séance.')
          : t('Les changements d’ordres de ce trade ne sont gardés que depuis le {day} à l’horloge du run, quand leur journal a commencé : un déplacement d’avant n’a laissé que le dernier prix de l’ordre. Quand il diffère du plan, il figure sans date ; un ordre déplacé puis revenu à son prix ne se voit pas.', { day: day(run, trade.changesFrom) })}{' '}
        {t(DATES_HOW)}
      </p>
    </div>
  );
}

function ResultPart({ run, trade }: { run: LabRun; trade: LabTrade }) {
  const currency = run.baseCurrency;
  const unit = trade.entryPrice !== null && trade.decision?.stop != null ? Math.abs(trade.entryPrice - trade.decision.stop) : null;
  const excursion = trade.excursion;
  const away = (perShare: number, sign: 1 | -1) => {
    const pct = trade.entryPrice ? formatPct((sign * perShare * 100) / trade.entryPrice, 1, true) : '';
    return unit ? `${formatR((sign * perShare) / unit, true)} · ${formatQuote(sign * perShare)} · ${pct}` : `${formatQuote(sign * perShare)} · ${pct}`;
  };
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label={t('Sortie')} value={trade.exitPrice === null ? dash : formatQuote(trade.exitPrice)}>
          <ExitTag reason={trade.exit} /> {trade.closedAt !== null ? day(run, trade.closedAt) : EXIT_COPY[trade.exit].title}
        </Tile>
        <Tile label={t('Résultat net')} value={trade.pnl === null ? dash : <Money value={trade.pnl} currency={currency} signed />} tone={signClass(trade.pnl)}>
          {trade.pnl === null
            ? t('Réalisé à la clôture du trade seulement.')
            : t('{commissions} de commissions déduites ; {slippage} de glissement, déjà dans les prix d’exécution.', { commissions: formatMoney(trade.commissions, currency), slippage: formatMoney(trade.slippage, currency) })}
        </Tile>
        <Tile label="R" value={trade.r === null ? dash : formatR(trade.r, true)} tone={signClass(trade.r)}>
          {trade.risk === null ? t('Sans stop prévu connu, pas de R.') : `${t('1 R = {amount} : de l’entrée moyenne au stop prévu, pour {shares}', { amount: formatMoney(trade.risk, currency), shares: t('{count} action', { count: trade.qty }) })}. ${t(R_BASIS)}`}
        </Tile>
        <Tile label={t('Pire et meilleur écart')} value={excursion ? <span className="text-figure">{unit ? `${formatR(-excursion.adverse / unit)} / ${formatR(excursion.favourable / unit, true)}` : `${formatQuote(-excursion.adverse)} / ${formatQuote(excursion.favourable)}`}</span> : dash}>
          {excursion ? (
            <>
              <span className="block text-critical-ink">{t('Pire : {away}', { away: away(excursion.adverse, -1) })}</span>
              <span className="block text-good-ink">{t('Meilleur : {away}', { away: away(excursion.favourable, 1) })}</span>
            </>
          ) : (
            MISSING.excursion
          )}
        </Tile>
      </div>
      <p className="text-2xs text-muted">{t(EXCURSION_HOW)}</p>
      {trade.closeTurn && (
        <div className="grid gap-1.5 border-l-2 border-rule-strong pl-4">
          <p className="text-2xs text-muted">{t('Écrit par Hermes au tour {n}, celui où il a envoyé la clôture :', { n: trade.closeTurn.n })}</p>
          {trade.closeTurn.summary && <p className="max-w-prose text-ink">{trade.closeTurn.summary}</p>}
          {trade.closeTurn.notes.map((note, i) => (
            <div key={i} className="max-w-prose">
              <Markdown text={note} />
            </div>
          ))}
          {!trade.closeTurn.summary && trade.closeTurn.notes.length === 0 && <p className="text-2xs text-ink-2">{t('Ni résumé ni note à ce tour.')}</p>}
        </div>
      )}
      {trade.exit === 'closed' && !trade.closeTurn && <p className="text-2xs text-ink-2">{t('Le tour où Hermes a envoyé la clôture n’est pas dans le registre : pas de note à montrer.')}</p>}
    </div>
  );
}

const Tile = ({ label, value, tone = 'text-ink', children }: { label: string; value: ReactNode; tone?: string; children: ReactNode }) => (
  <div className="grid content-start gap-1 border-t border-rule pt-3">
    <span className="text-2xs text-muted">{label}</span>
    <span className={`text-figure tabular-nums ${tone}`}>{value}</span>
    <span className="text-2xs text-ink-2">{children}</span>
  </div>
);

function TradeChart({ run, trade }: { run: LabRun; trade: LabTrade }) {
  const moved = trade.steps.some((step) => step.kind === 'change' && step.role === 'stop' && step.change === 'price');
  return (
    <div className="grid gap-3">
      <LabChart run={run} symbol={trade.symbol} trades={[trade]} focus={trade} />
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-2xs text-ink-2">
        <li>
          <span aria-hidden="true" className="mr-1.5 inline-block w-5 border-t-2 border-set align-middle" />
          {t('entrée, au prix moyen exécuté')}
        </li>
        <li>
          <span aria-hidden="true" className="mr-1.5 inline-block w-5 border-t-2 border-critical align-middle" />
          {moved ? t('stop, ses déplacements en marches') : t('stop')}
        </li>
        <li>
          <span aria-hidden="true" className="mr-1.5 inline-block w-5 border-t-2 border-good align-middle" />
          {t('objectif')}
        </li>
        <li>
          <span aria-hidden="true" className="mr-1.5 inline-block w-5 border-t-2 border-dashed border-muted align-middle" />
          {t('pointillé : un niveau déplacé à une date que le registre ne garde pas')}
        </li>
        <li>{t('flèches : chaque exécution, au prix, achat à gauche, vente à droite')}</li>
      </ul>
      <p className="text-2xs text-muted">
        {t('Les bougies du labo autour du trade, jusqu’à l’horloge au plus. Le plan vient des ordres : un niveau s’y trace dès la séance où l’ordre a été passé, un déplacement à la séance qui suit celle où Hermes l’a décidé.')}{' '}
        {trade.closedAt === null ? t('Ses tracés de Hermes liés au trade sont montrés tant qu’il est ouvert.') : t('Les tracés de Hermes liés à ce trade ont été effacés à sa clôture, comme le labo le fait : seul le plan tiré des ordres reste.')}
      </p>
    </div>
  );
}
