import { aboveDetail, DETAIL_HEADING } from '../../../shared/analysis-record.ts';
import { tradeCautions } from '../../../shared/behaviour.ts';
import { tagName, type JournalTag } from '../../../shared/journal-tags.ts';
import type { Account, ChartAnalysis, Check, CoachingNote, Limits, TradeSummary } from '../../../shared/schemas.ts';
import { DAY_MS, deskDay, deskTime, HOUR_MS, MINUTE_MS } from '../../../shared/time.ts';
import { maskAmounts } from '../mcp/discreet.ts';
import type { CoachingStore } from './coaching-store.ts';
import type { RulesStore } from './rules-store.ts';

// The trader's record as Hermes has it in front of him at each exchange, for his objection before a trade to come from
// the trader's own facts: the rules he adopted, his last reviews, his mistakes, his orders past a limit, his day. Counts,
// R and percents only, never an amount; written for Hermes alone, in English as his prompts are, the reviews' lines
// and the trader's names.
export type RecordSources = {
  trades: () => TradeSummary[];
  account: () => Account;
  limits: () => Limits;
  ordersSince: (since: number) => { submittedAt: number; checks: Check[] }[];
  coaching: Pick<CoachingStore, 'ofKind'>;
  rules: Pick<RulesStore, 'all'>;
  mistakes: () => readonly JournalTag[];
  discreet: () => boolean;
  now: () => number;
};

const WEEKLY_TOLD = 4;
const LINE_MAX = 320;
const MISTAKES_DAYS = 90;
const ORDERS_DAYS = 30;
// A heading is shorter: the line that says something.
const SENTENCE_MIN = 60;
const MAIN_ERROR = /^(erreur dominante|dominant (process )?error|my reading)/i;
const WORK_ON = /^(what will decide it|to work on)/i;
// The labels of the daily signal's form: a review that has them names each thing or has none.
const FORMED = /^(what is happening|why it matters|my reading|what will decide it|for you|follow-up)\b/i;

const signed = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`;
const ago = (ms: number) => (ms < 2 * HOUR_MS ? counted(Math.max(1, Math.floor(ms / MINUTE_MS)), 'minute') : counted(Math.floor(ms / HOUR_MS), 'hour'));

// A review in three lines: its title, its main error (its first full sentence when it names none), and its last line,
// the one point to work on. The week's review is read down to its detail.
function reviewTold({ kind, body }: CoachingNote): string {
  const lines = ((kind === 'weekly' && aboveDetail(body).above) || body).split('\n').map((line) => line.replace(/^(?:[#\s]|[-*•]\s)+|\*\*/g, '').trim()).filter(Boolean);
  const [title, ...rest] = lines;
  const formed = rest.some((line) => FORMED.test(line));
  const error = rest.find((line) => MAIN_ERROR.test(line)) ?? (formed ? undefined : rest.find((line) => line.length >= SENTENCE_MIN));
  const kept = [...new Set([title, error, rest.find((line) => WORK_ON.test(line)) ?? (formed ? undefined : rest.at(-1))])].filter((line) => line !== undefined);
  return kept.map((line) => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line)).join(' / ');
}

// Hermes' last analysis of the stock, for him to sum up aloud when asked: its text down to its detail, and its plan. The
// newest first in `analyses`; a chat answer is no analysis.
const ANALYSIS_MAX = 1_800;
export function analysisTold(analyses: readonly ChartAnalysis[], symbol: string, now: number): string {
  const framed = analyses.filter((a) => a.kind !== 'chat');
  const running = framed.find((a) => a.status === 'pending');
  const done = framed.find((a) => a.status === 'done');
  const lines = (done?.answer ?? '').split('\n');
  const detail = lines.findIndex((line) => DETAIL_HEADING.test(line.replace(/^#+\s*/, '')));
  const text = (detail < 0 ? lines : lines.slice(0, detail)).join('\n').trim();
  return [
    ...(running ? [`An analysis of ${symbol} on ${running.period} is on its way, asked ${ago(now - running.requestedAt)} ago.`] : []),
    ...(done
      ? [
          `Your last analysis of ${symbol}, ${done.kind}, on ${done.period}, asked ${ago(now - done.requestedAt)} ago:`,
          text.length > ANALYSIS_MAX ? `${text.slice(0, ANALYSIS_MAX)}…` : text,
          ...(done.plan ? [`Its plan: entry ${done.plan.entry}, stop ${done.plan.stop}, target ${done.plan.target}. ${done.plan.invalidation}`] : []),
        ]
      : []),
  ].join('\n');
}

export function traderRecord({ trades, account, limits, ordersSince, coaching, rules, mistakes, discreet, now }: RecordSources, symbol: string): string {
  const at = now();
  const dayStart = deskTime(deskDay(at));
  const hidden = (text: string) => (discreet() ? maskAmounts(text) : text);
  const adopted = rules.all().filter((rule) => rule.status === 'adopted');
  const weekly = coaching.ofKind('weekly', WEEKLY_TOLD);
  const month = coaching.ofKind('review', 1);

  const all = trades().filter((trade) => !trade.test);
  const closed = all.flatMap((trade) => (trade.closedAt === null || trade.pnl === null ? [] : [{ ...trade, closedAt: trade.closedAt, pnl: trade.pnl }]));
  const losses = closed.filter((trade) => trade.pnl < 0);

  const tagged = Map.groupBy(
    closed.filter((trade) => at - trade.closedAt < MISTAKES_DAYS * DAY_MS).flatMap((trade) => trade.mistakes.map((id) => ({ id, r: trade.r }))),
    ({ id }) => id,
  );
  const mistakesTold = [...tagged]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([id, of]) => {
      const rs = of.flatMap(({ r }) => (r === null ? [] : [r]));
      return `${tagName(mistakes(), id)}, ${counted(of.length, 'trade')}${rs.length > 0 ? `, ${signed(rs.reduce((sum, r) => sum + r, 0))} R` : ''}`;
    });

  const orders = ordersSince(at - ORDERS_DAYS * DAY_MS);
  const past = orders.filter((order) => order.checks.some((check) => check.state === 'breached'));
  const afterLoss = past.filter((order) => losses.some((loss) => loss.closedAt <= order.submittedAt && deskDay(loss.closedAt) === deskDay(order.submittedAt)));

  const { tradesToday, dayPnl, nav } = account();
  const { TRADES_PER_DAY, DAY_LOSS_PCT } = limits();
  const closedToday = closed.filter((trade) => trade.closedAt >= dayStart);
  const last = losses.filter((trade) => trade.closedAt >= dayStart).sort((a, b) => b.closedAt - a.closedAt)[0];
  const dayPct = (dayPnl / nav) * 100;
  const today = [
    `${tradesToday} of the ${TRADES_PER_DAY} trades a day his limit allows`,
    `${counted(closedToday.length, 'trade')} closed, ${closedToday.filter((trade) => trade.pnl < 0).length} lost`,
    ...(last ? [`the last loss ${ago(at - last.closedAt)} ago, on ${last.symbol}${last.r === null ? '' : `, ${signed(last.r)} R`}`] : []),
    ...(Number.isFinite(dayPct) ? [`the day at ${signed(dayPct)}% of the account, his limit -${DAY_LOSS_PCT}%`] : []),
  ];

  return [
    'His record on this account, kept by the desk:',
    adopted.length > 0
      ? `Rules he adopted: ${adopted.map((rule) => `"${hidden(rule.text)}"${rule.judged > 0 ? ` (broken on ${rule.broken} of ${counted(rule.judged, 'trade')} judged)` : ''}`).join(' | ')}`
      : 'He has adopted no rule.',
    ...(weekly.length > 0 ? ['Weekly reviews, the latest first (title / main error / what to work on):', ...weekly.map((note) => `- ${hidden(reviewTold(note))}`)] : ['No weekly review yet.']),
    ...month.map((note) => `Month's review: ${hidden(reviewTold(note))}`),
    mistakesTold.length > 0 ? `Mistakes he tagged, last ${MISTAKES_DAYS} days: ${mistakesTold.join(' | ')}.` : `No mistake tagged in the last ${MISTAKES_DAYS} days.`,
    `Last ${ORDERS_DAYS} days: ${counted(orders.length, 'order')} sent, ${past.length} past a limit${past.length > 0 ? `, ${afterLoss.length} of them the same day after a loss` : ''}.`,
    `Today: ${today.join('; ')}.`,
    ...tradeCautions(closed, symbol, at).map((caution) => `The ticket warns him: ${caution}`),
  ].join('\n');
}
