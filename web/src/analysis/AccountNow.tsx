import type { Account, ListingCurrency } from '../../../shared/schemas.ts';
import type { ReactNode } from 'react';
import { formatFixed, formatMoney, formatPct, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { marginInterest, PACE_FROM_DAY } from './margin-interest.ts';
import { Block, dash, RATIO_DECIMALS } from './performance-pieces.tsx';
import { t } from '../../../shared/text.ts';

type LedgerRow = { label: string; value: ReactNode; note?: string; tone?: string };

// Figures read as a statement: the label on the left, the amount on the right.
function Ledger({ title, rows }: { title: string; rows: LedgerRow[] }) {
  return (
    <div className="grid content-start gap-1">
      <h3 className="text-2xs font-bold text-muted">{title}</h3>
      <dl className="grid divide-y divide-rule border-y border-rule">
        {rows.map((row) => (
          <div key={row.label} className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 py-1.5">
            <dt className="text-ink-2">
              {row.label}
              {row.note && <span className="block text-2xs text-muted">{row.note}</span>}
            </dt>
            <dd className={`tabular-nums ${row.tone ?? 'text-ink'}`}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// How much room the margin leaves, by IBKR's cushion (the excess liquidity over the account's value): ample, to watch,
// or thin, the word always beside the colour.
const CUSHION_LOOK = [
  { below: 0.1, bar: 'bg-critical', word: 'low' },
  { below: 0.25, bar: 'bg-warning', word: 'to watch' },
  { below: Infinity, bar: 'bg-good', word: 'comfortable' },
];

// What stands between the account and IBKR's forced liquidation: the amount, and the cushion as a gauge. The Simulation
// sells nothing of itself: the gauge says so.
function LiquidationMeter({ excess, cushion, currency, simulated }: { excess: number | undefined; cushion: number; currency: ListingCurrency; simulated: boolean }) {
  const known = Number.isFinite(cushion);
  const share = known ? Math.min(1, Math.max(0, cushion)) : 0;
  const look = CUSHION_LOOK.find((l) => share < l.below)!;
  const said = known ? t('Margin cushion {pct}, {word}', { pct: formatPct(cushion * 100, 0), word: look.word }) : 'Margin cushion unknown';
  return (
    <div className="grid content-start gap-1.5">
      <span className="text-2xs text-muted">Before liquidation</span>
      <span className="text-figure font-bold tabular-nums text-ink">{excess === undefined || !Number.isFinite(excess) ? dash : <Money value={excess} currency={currency} />}</span>
      <div
        role="meter"
        aria-label="Margin cushion"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
        className="h-2 overflow-hidden rounded-full bg-raised"
      >
        <span className={`block h-full rounded-full ${look.bar}`} style={{ width: `${share * 100}%` }} />
      </div>
      <span className="text-2xs text-ink-2">
        {simulated ? t('{cushion}. At zero, the Simulation refuses any order that adds risk, but sells nothing on its own.', { cushion: said }) : t('{cushion}. When it reaches zero, IBKR sells positions on its own.', { cushion: said })}
      </span>
    </div>
  );
}

// The account as IBKR counts it now, whatever the period: what it is worth, what it holds, and what the margin leaves.
export function AccountNow({ account, now = Date.now() }: { account: Account; now?: number }) {
  const { baseCurrency: currency, balances, nav, grossPositionValue: gross } = account;
  const known = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);
  const money = (v: number | undefined) => (known(v) ? <Money value={v} currency={currency} /> : dash);
  const signed = (v: number | undefined) => (known(v) ? <Money value={v} currency={currency} signed /> : dash);
  const leverage = gross / nav;
  // The day's realized as the desk matches the trades, above IBKR's average-cost figure.
  const dayRealized = account.dayRealized;
  const cash = balances?.cash;
  // What the margin loan costs, by IBKR's own accrual: beside the leverage it comes from.
  const interest = marginInterest(balances?.accruedCash, now);
  // The cash currency by currency, when the total hides something: several currencies, or one other than the base. A
  // loan in dollars is charged its interest whatever euros sit beside it.
  const currencies = account.cashByCurrency ?? [];
  const split = currencies.length > 1 || currencies.some((c) => c.currency !== currency);
  const cashRows: LedgerRow[] = split
    ? currencies.map((c) => ({
        label: t('of which {currency}', { currency: c.currency }),
        value: <Money value={c.amount} currency={c.currency} />,
        ...(c.amount < 0
          ? { note: Number.isFinite(c.base) && c.currency !== currency ? t('Borrowed on margin, with interest: {base}', { base: formatMoney(c.base, currency) }) : 'Borrowed on margin, with interest' }
          : c.currency !== currency && Number.isFinite(c.base)
            ? { note: t('That is {base}', { base: formatMoney(c.base, currency) }) }
            : {}),
      }))
    : [];
  return (
    <Block id="account-now" title="Your account today" lead={account.simulated ? 'Live, whatever period you pick below. Margin follows IBKR’s rule for stocks (Reg T), but the Simulation charges no interest or borrow fees and has no 4× day-trading leverage. It never liquidates: below the maintenance margin, it refuses any order that adds risk.' : 'IBKR’s live figures, whatever the period picked below.'}>
      <div className="grid gap-6 desk:grid-cols-2">
        <div className="grid content-start gap-0.5">
          <span className="text-2xs text-muted">Net liquidation value</span>
          <span className="text-4xl font-bold tabular-nums text-ink">{money(nav)}</span>
          <span className="text-2xs text-ink-2">If everything were sold, cash included</span>
        </div>
        <LiquidationMeter excess={balances?.excessLiquidity} cushion={account.marginCushion} currency={currency} simulated={account.simulated === true} />
      </div>
      <div className="grid gap-6 desk:grid-cols-2">
        <Ledger
          title="Holdings"
          rows={[
            split
              ? { label: 'Cash', value: money(cash), note: t('All currencies, in {currency}', { currency }) }
              : { label: 'Cash', value: money(cash), ...(known(cash) && cash < 0 && { note: 'Negative: borrowed on margin, with interest' }) },
            ...cashRows,
            // Leverage starts past the capital: under it, the figure is the share of the capital invested, the rest is cash.
            { label: 'Positions value', value: money(gross), ...(Number.isFinite(leverage) && { note: leverage >= 1 ? t('Leverage {x}×', { x: formatFixed(leverage, RATIO_DECIMALS) }) : t('{pct} of equity invested', { pct: formatPct(leverage * 100, 0) }) }) },
            ...(interest
              ? [
                  interest.perMonth !== null
                    ? {
                        label: 'Margin loan interest',
                        value: (
                          <>
                            <Money value={interest.perMonth} currency={currency} /> a month
                          </>
                        ),
                        note: t('Estimated: {amount} accrued since the 1st of the month', { amount: formatMoney(interest.accrued, currency) }),
                      }
                    : { label: 'Margin loan interest', value: money(interest.accrued), note: t('Accrued, not charged yet: IBKR takes them around the 3rd business day of the next month. The monthly cost is estimated from the {day}th.', { day: PACE_FROM_DAY }) },
                ]
              : []),
            { label: 'Unrealized P&L', value: signed(balances?.unrealizedPnl), tone: known(balances?.unrealizedPnl) ? signClass(balances.unrealizedPnl) : undefined },
            ...(dayRealized !== undefined
              ? [{ label: 'Day realized', value: signed(dayRealized), note: 'The day’s buys and sales matched together, fees deducted', tone: signClass(dayRealized) }]
              : []),
            {
              label: account.simulated ? 'Realized' : 'IBKR realized',
              value: signed(balances?.realizedPnl),
              note: 'Sales valued at the position’s average cost',
              tone: known(balances?.realizedPnl) ? signClass(balances.realizedPnl) : undefined,
            },
          ]}
        />
        <Ledger
          title="Margin"
          rows={[
            { label: 'Available funds', value: money(balances?.availableFunds), note: 'Free for a new order' },
            { label: 'Buying power', value: money(balances?.buyingPower), note: 'What the margin lets you buy' },
            { label: 'Initial margin', value: money(balances?.initMargin) },
            { label: 'Maintenance margin', value: money(balances?.maintMargin), note: 'The minimum to keep' },
          ]}
        />
      </div>
    </Block>
  );
}

