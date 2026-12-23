import { useRef, useState } from 'react';
import { behaviourOf, BUSY_DAY, QUIET_DAY, winRate, type Behaviour, type Cut } from '../../../shared/behaviour.ts';
import { type Account, type AccountHistory, type ListingCurrency } from '../../../shared/schemas.ts';
import { tagName } from '../../../shared/journal-tags.ts';
import { useJournalTags } from '../limits/journal-tags.ts';
import { API } from '../../../shared/api.ts';
import { DAY_MONTH, formatDuration, formatFixed, formatMoney, formatPct, formatR, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { useTrades } from '../trades/use-trades.ts';
import { AnchorNav } from '../shell/anchor-nav.tsx';
import { LoadState, Segmented, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { IBKR_SETTINGS_BLOCK, openSettings } from '../shell/open-settings.ts';
import { AccountNow } from './AccountNow.tsx';
import { CalendarBlock } from './CalendarView.tsx';
import { AccountCurve, TradeCurve } from './Curves.tsx';
import { FiscalYears } from './FiscalYears.tsx';
import { Block, dash, Delta, RATIO_DECIMALS, Tile } from './performance-pieces.tsx';
import { MIN_BASELINE, performanceOf, SHARPE_MIN_DAYS, yearlyReturns, type SharpeShown, type Window } from '../../../shared/performance.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

const ALL_SYMBOLS = '';
const WINDOWS: { value: Window; label: string }[] = translated([
  { value: 'all', label: msg('Tout') },
  { value: '90', label: msg('90 j') },
  { value: '30', label: msg('30 j') },
  { value: '7', label: msg('7 j') },
]);
const SHARPE_MISSING: Record<Extract<SharpeShown, { missing: unknown }>['missing'], () => string> = {
  days: () => t('Il faut au moins {days} jours de trades', { days: SHARPE_MIN_DAYS }),
  capital: () => t('Capital inconnu'),
  flat: () => t('Résultats identiques chaque jour : pas d’écart à mesurer'),
};
// An annualised Sharpe under 1 earns less than an index for the time spent; from 2 it is good.
const SHARPE_GRADES = [
  { below: 1, label: msg('faible') },
  { below: 2, label: msg('correct') },
  { below: Infinity, label: msg('bon') },
];

// The page's blocks, in order: a sticky row of anchors glides to each one.
const ANCHORS = translated([
  { id: 'account-now', label: msg('Compte') },
  { id: 'period', label: msg('Période') },
  { id: 'calendar', label: msg('Calendrier') },
  { id: 'fiscal-years', label: msg('Années') },
]);

type Unit = 'money' | 'r' | 'account';
const unitsIn = (currency: ListingCurrency): { value: Unit; label: string }[] => [
  { value: 'money', label: currency === 'EUR' ? '€' : '$' },
  { value: 'r', label: 'R' },
  { value: 'account', label: t('Compte') },
];

// The result over a window, its curve, the statistics that say whether it holds, and the stocks it came from.
export function PerformanceView({ baseCurrency, account }: { baseCurrency: ListingCurrency; account: Account | null }) {
  // The current capital: what the figures without the Flex history measure against.
  const capital = account && Number.isFinite(account.nav) ? account.nav : null;
  const { trades, error } = useTrades();
  const [tags] = useJournalTags();
  const [period, setPeriod] = useState<Window>('all');
  const [symbol, setSymbol] = useState(ALL_SYMBOLS);
  const [unit, setUnit] = useState<Unit>('money');
  const scroller = useRef<HTMLDivElement>(null);
  // The account's value day by day, once the Flex query is set in the Réglages view; without it, the figures that need
  // it fall back to the current capital.
  // A failure only leaves those figures on the current capital, as without the Flex query.
  const { data: history } = useEngineData<AccountHistory>(API.accountHistory);
  if (!trades) return <LoadState error={error} waiting={t('Chargement des trades…')} />;

  const { symbols, stats, before, account: periodAccount, ratio, ranked, setups, mistakes } = performanceOf(trades, history?.days ?? null, { window: period, symbol, capital, now: Date.now() });
  const units = periodAccount ? unitsIn(baseCurrency) : unitsIn(baseCurrency).filter((u) => u.value !== 'account');
  const shownUnit = unit === 'account' && !periodAccount ? 'money' : unit;
  const money = (v: number) => <Money value={v} currency={baseCurrency} signed />;
  // In a sentence, where no element can carry the blur: the mask while the amounts are hidden.
  const moneyText = (v: number) => formatMoney(v, baseCurrency, true);
  const habits = behaviourOf(stats.curve.map((point) => point.trade));
  // The stock that made the most and the one that lost the most; one alone when a single stock traded.
  const extremes = ranked.length > 1 ? [{ word: t('Meilleure'), ...ranked[0]! }, { word: t('Pire'), ...ranked.at(-1)! }] : ranked.map((r) => ({ word: t('Seule'), ...r }));
  const widest = Math.max(1, ...extremes.map((s) => Math.abs(s.pnl)));
  const years = history ? yearlyReturns(history.days) : [];

  // The anchors' row sticks at the very top: the scroller carries no padding of its own, which Chrome would keep
  // above a sticky child.
  return (
    <div ref={scroller} className="relative min-h-0 overflow-auto px-4 pb-6 desk:px-8">
      <div className="mx-auto grid max-w-4xl grid-cols-1 pt-5">
        <ViewHeader title={t('Performance')}>
          {t('Ton compte, tes trades sur la période choisie, le calendrier et les années.')}
        </ViewHeader>

        <AnchorNav anchors={ANCHORS.filter((a) => (a.id === 'account-now' ? account !== null : a.id === 'fiscal-years' ? years.length > 0 : true))} scroller={scroller} />

        <div className="grid grid-cols-1 divide-y divide-rule-strong">
          {account && <AccountNow account={account} />}
          <Block
            id="period"
            title={t('Sur la période')}
            lead={t('Tes trades clôturés, nets de commissions, et le compte sur la même période. Chaque chiffre se compare à la période d’avant de même durée, dès qu’elle compte {count} trades.', { count: MIN_BASELINE })}
            controls={
              <div className="flex flex-wrap items-center gap-3">
                <Segmented label={t('Période')} options={WINDOWS} value={period} onChange={setPeriod} size="sm" className="w-64" />
                <select aria-label={t('Valeur')} value={symbol} onChange={(event) => setSymbol(event.target.value)} className="field px-2 py-1 text-2xs">
                  <option value={ALL_SYMBOLS}>{t('Toutes les valeurs')}</option>
                  {symbols.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </div>
            }
          >
            {history?.flex.error && (
              <p role="status" className="text-2xs text-warning">
                {history.days.length > 0 && t('Le relevé du compte s’arrête au {day}.', { day: DAY_MONTH.format(Date.parse(history.days.at(-1)!.day)) })} {history.flex.error}{' '}
                <button type="button" className="text-set underline" onClick={() => openSettings(IBKR_SETTINGS_BLOCK)}>
                  {t('Ouvrir les réglages')}
                </button>
              </p>
            )}
            {periodAccount && (
              <section aria-label={t('Compte')} className="grid gap-2">
                <h3 className="text-2xs font-bold text-muted">{t('Le compte')}</h3>
                <div className="grid grid-cols-2 gap-x-6 gap-y-5 desk:grid-cols-6">
                  <Tile
                    label={t('Valeur du compte')}
                    value={<Money value={periodAccount.end} currency={baseCurrency} />}
                    // The last close Flex gave, not the live value.
                    hint={t('Clôture du {day}', { day: DAY_MONTH.format(Date.parse(periodAccount.days.at(-1)!.day)) })}
                  />
                  <Tile label={t('Rendement réel')} value={formatPct(periodAccount.twr * 100, 2, true)} hint={t('TWR, dépôts et retraits mis à part')} />
                  <Tile label={t('Drawdown du compte')} value={periodAccount.maxDrawdown === 0 ? dash : formatPct(-periodAccount.maxDrawdown * 100, 2)} hint={t('Plus forte baisse depuis un sommet')} />
                  <Tile label={t('Dépôts et retraits')} value={periodAccount.flows === 0 ? dash : money(periodAccount.flows)} hint={t('Nets, sur la période')} />
                  <Tile
                    label={t('Hors trading')}
                    value={periodAccount.other === 0 ? dash : money(periodAccount.other)}
                    hint={t('Intérêts de marge, dividendes, frais IBKR')}
                    delta={<Delta now={periodAccount.other} before={null} render={moneyText} />}
                  />
                  <Tile
                    label={t('Frais')}
                    value={<Money value={stats.commissions} currency={baseCurrency} />}
                    hint={stats.trades ? t('Commissions IBKR déjà déduites, {amount} par trade', { amount: moneyText(stats.commissions / stats.trades) }) : t('Aucun trade clôturé sur la période')}
                    delta={<Delta now={stats.commissions} before={before?.commissions ?? null} render={moneyText} lowerIsBetter />}
                  />
                </div>
              </section>
            )}

            <h3 className="text-2xs font-bold text-muted">{t('Les trades')}</h3>
            {stats.trades === 0 ? (
              <>
                <p className="text-ink-2">{t('Aucun trade clôturé sur cette période. Élargis la période ou choisis une autre valeur.')}</p>
                {periodAccount && <AccountCurve stats={periodAccount} currency={baseCurrency} />}
              </>
            ) : (
              <>
                <section className="grid gap-3">
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <div className="grid gap-0.5">
                      <span className="text-2xs text-muted">{t('Résultat net')}</span>
                      <span className={`text-4xl font-bold tabular-nums ${signClass(stats.pnl)}`}>{money(stats.pnl)}</span>
                      <span className="text-2xs text-ink-2">
                        {capital ? t('{pct} du capital actuel, ', { pct: formatPct((stats.pnl / capital) * 100, 2, true) }) : ''}
                        {t('{count} trade', { count: stats.trades })}
                      </span>
                      <Delta now={stats.pnl} before={before?.pnl ?? null} render={moneyText} />
                    </div>
                    <Segmented label={t('Courbe')} options={units} value={shownUnit} onChange={setUnit} size="sm" className={periodAccount ? 'w-44' : 'w-24'} />
                  </div>
                  {shownUnit === 'account' && periodAccount ? (
                    <AccountCurve stats={periodAccount} currency={baseCurrency} />
                  ) : (
                    <TradeCurve points={stats.curve} unit={shownUnit === 'r' ? 'r' : 'money'} currency={baseCurrency} />
                  )}
                </section>

                <section className="grid grid-cols-2 gap-x-6 gap-y-5 desk:grid-cols-4">
                  <Tile
                    label={t('Taux de réussite')}
                    value={stats.winRate === null ? dash : formatPct(stats.winRate * 100, 0)}
                    hint={`${t('{count} gagnant', { count: stats.wins })}, ${t('{count} perdant', { count: stats.losses })}`}
                    delta={<Delta now={stats.winRate} before={before?.winRate ?? null} render={(v) => t('{n} pts', { n: formatFixed(v * 100, 0) })} />}
                  />
                  <Tile
                    label={t('Profit factor')}
                    value={stats.profitFactor === null ? dash : formatFixed(stats.profitFactor, RATIO_DECIMALS)}
                    hint={t('Gains bruts sur pertes brutes')}
                    delta={<Delta now={stats.profitFactor} before={before?.profitFactor ?? null} render={(v) => formatFixed(v, RATIO_DECIMALS)} />}
                  />
                  <Tile
                    label={t('Expectancy')}
                    value={stats.expectancyR === null ? dash : formatR(stats.expectancyR, true)}
                    hint={stats.withR ? t('Par trade, sur {trades} avec un stop prévu', { trades: t('{count} trade', { count: stats.withR }) }) : t('Aucun trade avec un stop prévu')}
                    delta={<Delta now={stats.expectancyR} before={before?.expectancyR ?? null} render={(v) => formatR(v, true)} />}
                  />
                  <Tile
                    label={t('Total R')}
                    value={stats.totalR === null ? dash : formatR(stats.totalR, true)}
                    hint={t('Somme des résultats en R')}
                    delta={<Delta now={stats.totalR} before={before?.totalR ?? null} render={(v) => formatR(v, true)} />}
                  />
                  <Tile
                    label={t('Gain moyen, perte moyenne')}
                    value={stats.avgWin === null ? dash : money(stats.avgWin)}
                    hint={stats.avgLoss === null ? t('Aucune perte') : t('Perte moyenne {amount}', { amount: moneyText(stats.avgLoss) })}
                  />
                  <Tile
                    label={t('Drawdown max')}
                    value={stats.maxDrawdown === 0 ? dash : money(-stats.maxDrawdown)}
                    hint={capital && stats.maxDrawdown ? t('{pct} du capital, du sommet au creux', { pct: formatPct((stats.maxDrawdown / capital) * 100, 2) }) : t('Du sommet au creux de la courbe')}
                    delta={<Delta now={stats.maxDrawdown} before={before?.maxDrawdown ?? null} render={moneyText} lowerIsBetter />}
                  />
                  <Tile
                    label={t('Sharpe')}
                    value={'missing' in ratio ? dash : formatFixed(ratio.value, RATIO_DECIMALS)}
                    hint={
                      'missing' in ratio
                        ? SHARPE_MISSING[ratio.missing]()
                        : t('{grade}, annualisé, {base}', { grade: t(SHARPE_GRADES.find((g) => ratio.value < g.below)!.label), base: ratio.base === 'account' ? t('sur la valeur du compte jour par jour') : t('sur le capital actuel') })
                    }
                  />
                  <Tile
                    label={t('Durée moyenne')}
                    value={stats.holdWin === null ? dash : t('{duration} gagnants', { duration: formatDuration(stats.holdWin) })}
                    hint={stats.holdLoss === null ? t('Aucune perte') : t('{duration} perdants', { duration: formatDuration(stats.holdLoss) })}
                  />
                </section>

                <section className="grid gap-2">
                  <h2 className="font-bold text-ink">{t('Par valeur')}</h2>
                  <ul className="grid divide-y divide-rule border-y border-rule">
                    {extremes.map((s) => (
                      <li key={s.word} className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] items-center gap-3 py-2 tabular-nums">
                        <span className="text-2xs text-muted">{s.word}</span>
                        <span className="font-bold text-ink">{s.symbol}</span>
                        <span className="h-1.5 rounded-full bg-raised">
                          <span
                            className={`block h-full rounded-full ${s.pnl >= 0 ? 'bg-good' : 'bg-critical'}`}
                            style={{ width: `${(Math.abs(s.pnl) / widest) * 100}%` }}
                          />
                        </span>
                        <span className={`text-right ${signClass(s.pnl)}`}>{money(s.pnl)}</span>
                        <span className="text-right text-2xs text-ink-2">{t('{count} trade', { count: s.trades })}</span>
                      </li>
                    ))}
                  </ul>
                </section>

                {(setups.length > 0 || mistakes.length > 0) && (
                  <section className="grid gap-2">
                    <h2 className="font-bold text-ink">{t('Par setup')}</h2>
                    <p className="text-2xs text-muted">{t('Tes setups sur la période, puis ce qu’a coûté chaque erreur notée dans Trades. Les R ne comptent que les trades avec un stop prévu.')}</p>
                    <table className="w-full border-collapse text-2xs tabular-nums">
                      <thead className="text-muted">
                        <tr className="border-b border-rule">
                          <th className="py-1.5 pr-3 text-left font-normal">{t('Setup')}</th>
                          <th className="w-px py-1.5 pl-3 max-desk:pl-1.5 text-right font-normal desk:whitespace-nowrap">{t('Trades')}</th>
                          <th className="w-px py-1.5 pl-3 max-desk:pl-1.5 text-right font-normal desk:whitespace-nowrap">{t('Taux de réussite')}</th>
                          <th className="w-px py-1.5 pl-3 max-desk:pl-1.5 text-right font-normal desk:whitespace-nowrap">{t('Expectancy')}</th>
                          <th className="w-px py-1.5 pl-3 max-desk:pl-1.5 text-right font-normal desk:whitespace-nowrap">{t('Résultat net')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {setups.map(({ key, stats: each }) => (
                          <tr key={key} className="border-b border-rule">
                            <td className="py-1.5 pr-3 text-ink">{tagName(tags.setups, key)}</td>
                            <td className="py-1.5 pl-3 max-desk:pl-1.5 text-right text-ink-2">{each.trades}</td>
                            <td className="py-1.5 pl-3 max-desk:pl-1.5 text-right text-ink-2">{each.winRate === null ? dash : formatPct(each.winRate * 100, 0)}</td>
                            <td className={`py-1.5 pl-3 max-desk:pl-1.5 text-right ${signClass(each.expectancyR ?? 0)}`}>{each.expectancyR === null ? dash : formatR(each.expectancyR, true)}</td>
                            <td className={`py-1.5 pl-3 max-desk:pl-1.5 text-right ${signClass(each.pnl)}`}>{money(each.pnl)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {mistakes.length > 0 && (
                      <table className="w-full border-collapse text-2xs tabular-nums">
                        <thead className="text-muted">
                          <tr className="border-b border-rule">
                            <th className="py-1.5 pr-3 text-left font-normal">{t('Erreur')}</th>
                            <th className="w-px py-1.5 pl-3 text-right font-normal desk:whitespace-nowrap">{t('Trades')}</th>
                            <th className="w-px py-1.5 pl-3 text-right font-normal desk:whitespace-nowrap">{t('Total R')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {mistakes.map(({ key, stats: each }) => (
                            <tr key={key} className="border-b border-rule">
                              <td className="py-1.5 pr-3 text-ink">{tagName(tags.mistakes, key)}</td>
                              <td className="py-1.5 pl-3 text-right text-ink-2">{each.trades}</td>
                              <td className={`py-1.5 pl-3 text-right ${signClass(each.totalR ?? 0)}`}>{each.totalR === null ? dash : formatR(each.totalR, true)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </section>
                )}

                <section className="grid gap-2">
                  <h2 className="font-bold text-ink">{t('Comportement')}</h2>
                  <p className="text-2xs text-muted">{t('Où tu gagnes et où tu perds : la durée, l’heure d’entrée, le rythme, les rentrées après une perte, le poids des extrêmes.')}</p>
                  <ul className="grid divide-y divide-rule border-y border-rule">
                    {behaviourRows(habits).map((row) => (
                      <li key={row.key} className="grid grid-cols-[1fr_5rem_4rem_6rem] items-baseline gap-3 py-1.5 tabular-nums max-desk:grid-cols-[1fr_auto_auto_auto] max-desk:gap-2">
                        <span className={row.head ? 'text-2xs text-muted' : 'text-ink-2'}>{row.label}</span>
                        <span className="text-right text-2xs text-ink-2">{row.cut.trades > 0 ? t('{count} trade', { count: row.cut.trades }) : dash}</span>
                        <span className="text-right text-ink-2">{winRate(row.cut) === null ? dash : formatPct(winRate(row.cut)! * 100, 0)}</span>
                        <span className={`text-right ${signClass(row.cut.pnl)}`}>{row.cut.trades > 0 ? money(row.cut.pnl) : dash}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-2xs text-ink-2">
                    {t('Les {count} plus gros gains font {wins}, les {count} plus grosses pertes {losses} : sans elles, {without}.', { count: habits.tails.count, wins: moneyText(habits.tails.wins), losses: moneyText(habits.tails.losses), without: moneyText(habits.tails.without) })}
                    {' '}
                    {t('{count} trades par jour en médiane, {max} au plus.', { count: habits.days.median, max: habits.days.max })}
                  </p>
                </section>
              </>
            )}
          </Block>

          <CalendarBlock baseCurrency={baseCurrency} />
          {years.length > 0 && <FiscalYears years={years} currency={baseCurrency} />}
        </div>
      </div>
    </div>
  );
}

// The behaviour cuts as rows: the time held, then the hours traded enough to read, then the rhythm and the re-entries.
const HOUR_MIN_TRADES = 5;
function behaviourRows(habits: Behaviour): { key: string; label: string; cut: Cut; head?: boolean }[] {
  return [
    ...habits.holds.map((cut) => ({ key: `hold:${cut.label}`, label: t(cut.label), cut })),
    ...habits.hours.filter((cut) => cut.trades >= HOUR_MIN_TRADES).map((cut) => ({ key: `hour:${cut.label}`, label: t('Entrée à {hour} h', { hour: cut.label }), cut })),
    { key: 'busy', label: t(habits.days.busy.label, { count: BUSY_DAY }), cut: habits.days.busy },
    { key: 'quiet', label: t(habits.days.quiet.label, { count: QUIET_DAY }), cut: habits.days.quiet },
    { key: 'reentry', label: t(habits.reentry.label), cut: habits.reentry },
  ];
}
