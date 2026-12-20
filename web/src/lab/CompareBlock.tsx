import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import type { LabEquityPoint, LabRun } from '../../../shared/lab.ts';
import { realTime } from '../../../shared/lab-universe.ts';
import { mean } from '../../../shared/numbers.ts';
import { closedTrades, maxDrawdownOf, statsOf } from '../../../shared/performance.ts';
import type { TradeSummary } from '../../../shared/schemas.ts';
import { getJson } from '../api.ts';
import { Block, dash } from '../analysis/performance-pieces.tsx';
import { formatPct, formatR } from '../format.ts';
import { Money } from '../Money.tsx';
import { t } from '../../../shared/i18n.ts';
import { DAY } from './LabJournal.tsx';
import { closedHolds, MEAN_HELD_HOW, sessionCounter, sessionsText, tenths } from './sessions.ts';

const MOST_COMPARED = 4;
const CURVE = { width: 600, height: 180, pad: 8 };
// One stroke per run, told apart by its dash: the palette stays the desk's inks.
const DASHES = ['', '6 4', '2 3', '10 3 2 3'];

type Measured = { run: LabRun; equity: LabEquityPoint[]; trades: TradeSummary[] };

// The deepest fall of the NAV from a peak, in percent.
const drawdownOf = (equity: readonly LabEquityPoint[]) => maxDrawdownOf(equity.map((point) => point.nav)) * 100;

// The runs side by side: their NAV indexed at 100 from their first bar, on one chart, and their figures in one table.
// Two strategies on the same bars, or one strategy on two periods, read at a glance.
export function CompareBlock({ runs }: { runs: readonly LabRun[] }) {
  const [picked, setPicked] = useState<string[]>(() => runs.slice(0, MOST_COMPARED).map((run) => run.id));
  const [measured, setMeasured] = useState<Measured[]>([]);
  const chosen = runs.filter((run) => picked.includes(run.id));
  const key = chosen.map((run) => `${run.id}:${run.turns}`).join(',');
  useEffect(() => {
    let cancelled = false;
    Promise.all(
      chosen.map(async (run) => {
        const base = `${API.lab}/runs/${encodeURIComponent(run.id)}`;
        const [equity, trades] = await Promise.all([getJson<LabEquityPoint[]>(`${base}/equity`), getJson<TradeSummary[]>(`${base}/trades`)]);
        return { run, equity, trades };
      }),
    ).then((loaded) => !cancelled && setMeasured(loaded), () => !cancelled && setMeasured([]));
    return () => {
      cancelled = true;
    };
    // The runs' ids and turns are the key: the polled array, new each time, does not fetch again by itself.
  }, [key]);
  if (runs.length < 2) return null;
  const toggle = (id: string) => setPicked((current) => (current.includes(id) ? current.filter((each) => each !== id) : current.length < MOST_COMPARED ? [...current, id] : current));

  // Each run indexed at 100 on its first bar; the x axis counts bars, so periods of different dates still line up.
  const series = measured.map(({ run, equity }) => ({ run, values: equity.map((p) => (p.nav / run.capital) * 100) }));
  const longest = Math.max(1, ...series.map((s) => s.values.length));
  const all = series.flatMap((s) => s.values);
  const low = Math.min(100, ...all);
  const high = Math.max(100, ...all);
  const span = high - low || 1;
  const x = (i: number) => (i / Math.max(1, longest - 1)) * CURVE.width;
  const y = (v: number) => CURVE.pad + (1 - (v - low) / span) * (CURVE.height - 2 * CURVE.pad);

  return (
    <Block id="lab-compare" title={t('Comparer les runs')} lead={t('La valeur de chaque run, en base 100 depuis sa première bougie, et ses chiffres côte à côte : deux stratégies sur les mêmes bougies, ou une stratégie sur deux périodes.')}>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-2xs text-ink-2">
        {runs.map((run, i) => (
          <label key={run.id} className="flex items-center gap-1.5">
            <input type="checkbox" checked={picked.includes(run.id)} onChange={() => toggle(run.id)} disabled={!picked.includes(run.id) && picked.length >= MOST_COMPARED} />
            <svg width="22" height="8" aria-hidden="true">
              <line x1="0" x2="22" y1="4" y2="4" className="stroke-ink" strokeWidth="1.5" strokeDasharray={DASHES[picked.indexOf(run.id) === -1 ? i % DASHES.length : picked.indexOf(run.id)]} />
            </svg>
            {run.name}
          </label>
        ))}
      </div>
      {series.length > 0 && (
        <figure className="grid gap-1">
          <svg viewBox={`0 0 ${CURVE.width} ${CURVE.height}`} preserveAspectRatio="none" role="img" aria-label={t('Valeur des runs en base 100')} className="h-48 w-full">
            <line x1="0" x2={CURVE.width} y1={y(100)} y2={y(100)} className="stroke-rule" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
            {series.map((s, i) => (
              <polyline key={s.run.id} points={s.values.map((v, j) => `${x(j)},${y(v)}`).join(' ')} fill="none" className="stroke-ink" strokeWidth="1.5" strokeDasharray={DASHES[i]} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          <figcaption className="flex justify-between text-2xs text-muted">
            <span>{t('Base 100 au départ de chaque run ; l’axe compte les séances.')}</span>
            <span>{t('{count} séance', { count: longest })}</span>
          </figcaption>
        </figure>
      )}
      {measured.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-2xs tabular-nums">
            <thead className="text-left text-muted">
              <tr>
                <th className="py-1 pr-3 font-normal">{t('Run')}</th>
                <th className="py-1 pr-3 font-normal">{t('Période')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Valeur du compte')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Rendement')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Drawdown max')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Trades')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Gagnants')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Espérance (R)')}</th>
                <th className="py-1 pr-3 text-right font-normal">{t('Profit factor')}</th>
                <th className="py-1 text-right font-normal" title={t(MEAN_HELD_HOW)}>
                  {t('Durée moyenne')}
                </th>
              </tr>
            </thead>
            <tbody>
              {measured.map(({ run, equity, trades }) => {
                const stats = statsOf(closedTrades(trades));
                const holds = closedHolds(trades, sessionCounter(equity));
                const held = holds && mean(holds);
                return (
                  <tr key={run.id} className="border-t border-rule">
                    <td className="py-1 pr-3 font-bold text-ink">
                      {run.name} <span className="font-normal text-muted">v{run.strategyVersion}</span>
                    </td>
                    <td className="py-1 pr-3">
                      {DAY.format(realTime(run, run.startTime))} → {DAY.format(realTime(run, run.clock))}
                    </td>
                    <td className="py-1 pr-3 text-right">
                      <Money value={run.nav} currency={run.baseCurrency} />
                    </td>
                    <td className="py-1 pr-3 text-right">{formatPct((run.nav / run.capital - 1) * 100, 1, true)}</td>
                    <td className="py-1 pr-3 text-right">{equity.length > 1 ? formatPct(drawdownOf(equity), 1) : dash}</td>
                    <td className="py-1 pr-3 text-right">{stats.trades}</td>
                    <td className="py-1 pr-3 text-right">{stats.winRate === null ? dash : formatPct(stats.winRate * 100, 0)}</td>
                    <td className="py-1 pr-3 text-right">{stats.expectancyR === null ? dash : formatR(stats.expectancyR, true)}</td>
                    <td className="py-1 pr-3 text-right">{stats.profitFactor === null ? dash : stats.profitFactor.toFixed(2)}</td>
                    <td className="py-1 text-right">{sessionsText(held == null ? null : tenths(held))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Block>
  );
}
