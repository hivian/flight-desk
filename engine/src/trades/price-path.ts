import type { Bar, Period, Preset, TradeSummary } from '../../../shared/schemas.ts';
import { messageOf } from '../../../shared/errors.ts';
import { HOUR_MS } from '../../../shared/time.ts';
import { PAGE_SPAN_MS } from '../broker/ibkr-mapping.ts';
import { msg, t } from '../../../shared/i18n.ts';

// The finest bars whose single page, ending at the path's end, still reaches back to its start.
const PATH_PERIODS: Preset[] = ['5m', '1h'];
const LONG_PATH: Preset = '1D';
// Room before the entry and past the exit, as a share of the trade's length, an hour at least.
const PATH_MARGIN = 0.5;
const NO_BARS = msg('Aucune bougie : la valeur n’est plus suivie par le poste, ou le courtier n’en fournit pas pour cette période.');

export type BarSource = (symbol: string, period: Period, to: number) => Promise<Bar[]>;
type PricePath = { period: Period; bars: Bar[]; error?: string };

// The bars around a trade, from a little before its entry to a little past its exit, never past now.
export async function pricePath(trade: TradeSummary, bars: BarSource, now: number): Promise<PricePath> {
  const end = trade.closedAt ?? now;
  const length = end - trade.openedAt;
  const before = Math.max(length * PATH_MARGIN, HOUR_MS);
  const until = Math.min(end + Math.max(length * PATH_MARGIN, HOUR_MS), now);
  const period = PATH_PERIODS.find((p) => until - (trade.openedAt - before) <= PAGE_SPAN_MS[p]) ?? LONG_PATH;
  try {
    // ponytail: an IBKR stock in no list and no longer held has no bars here; following it for the review would fix that.
    const all = await bars(trade.symbol, period, until);
    const kept = all.filter((b) => b.time >= trade.openedAt - before && b.time <= until);
    return kept.length > 0 ? { period, bars: kept } : { period, bars: kept, error: t(NO_BARS) };
  } catch (failure) {
    return { period, bars: [], error: `Bougies indisponibles : ${messageOf(failure)}` };
  }
}
