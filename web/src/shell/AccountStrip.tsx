import type { ReactNode } from 'react';
import type { Account } from '../../../shared/schemas.ts';
import { formatPct, orUnknown, signClass } from '../format.ts';
import { Money } from '../Money.tsx';

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid leading-tight">
      {/* On a phone a large account cuts the labels short, never a figure, and the line never slides sideways. */}
      <span className="text-2xs text-muted max-desk:truncate">{label}</span>
      {/* The figure leads, its label stays quiet above it (Refactoring UI: labels support the data). */}
      <span className="text-sm font-bold tabular-nums">{children}</span>
    </div>
  );
}


export function AccountStrip({ account }: { account: Account | null }) {
  if (!account) return <span className="text-2xs text-muted">Account not connected</span>;
  const currency = account.baseCurrency;
  return (
    <div className="flex items-center gap-2 whitespace-nowrap max-desk:w-full max-desk:justify-between">
      <Stat label="Equity">{orUnknown(account.nav, (v) => <Money value={v} currency={currency} />)}</Stat>
      <Stat label={'Day P&L'}>
        {Number.isFinite(account.dayPnl) ? (
          // The desk's day, not IBKR's (whose day for a US stock ends near 6 a.m. in Paris): TWS may show another figure.
          <span title="Since midnight, desk time, measured on the account’s value.">
            <span className={signClass(Math.round(account.dayPnl))}>
              <Money value={account.dayPnl} currency={currency} signed />
            </span>
            <span className="text-muted"> {orUnknown((account.dayPnl / account.nav) * 100, (v) => formatPct(v, 1, true))}</span>
          </span>
        ) : (
          // IBKR sends the day's P&L with the first change of the session: none yet after a start on a closed market.
          <span className="text-muted" title={'IBKR has not sent the day P&L yet: it comes with the session’s first quote.'}>
            —
          </span>
        )}
      </Stat>
      <Stat label="Margin cushion">{orUnknown(account.marginCushion * 100, (v) => formatPct(v, 0))}</Stat>
    </div>
  );
}
