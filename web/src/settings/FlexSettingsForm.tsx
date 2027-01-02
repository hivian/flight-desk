import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import type { FlexStatus } from '../../../shared/schemas.ts';
import { postJson, putJson } from '../api.ts';
import { DATE_TIME, dayFormat } from '../format.ts';
import { useEngineData } from '../use-engine.ts';
import { t } from '../../../shared/text.ts';

const SINCE = dayFormat({ day: 'numeric', month: 'long', year: 'numeric' });
// The query's three sections, by the names the Client Portal gives them and their fields, and what the desk takes from each.
const SECTIONS = [
  { name: 'Net Asset Value (NAV) Summary in Base', use: 'The account’s value each day', fields: 'Report Date, Total' },
  { name: 'Cash Transactions', use: 'Deposits, withdrawals, interest and dividends', fields: 'Type, Amount, FX Rate to Base, Date/Time, Report Date' },
  {
    name: 'Trades',
    use: 'The trades placed without the desk',
    fields: 'Symbol, Currency, FX Rate to Base, Asset Class, Buy/Sell, Quantity, Trade Price, Proceeds, IB Commission, IB Commission Currency, Date/Time, IB Order ID, IB Execution ID, Order Reference, Level of Detail',
  },
];

// The Flex query that gives the account's value day by day: its id and the service's token, entered here once.
export function FlexSettingsForm() {
  const { data: status, error, set, fail } = useEngineData<FlexStatus>(API.flexSettings);
  // The id as typed; null shows the stored one.
  const [typedId, setTypedId] = useState<string | null>(null);
  const queryId = typedId ?? status?.queryId ?? '';
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  const run = (request: Promise<FlexStatus>) => {
    setBusy(true);
    request
      .then((next) => {
        set(next);
        setToken('');
      }, fail)
      .finally(() => setBusy(false));
  };

  return (
    <form
      className="grid grid-cols-1 content-start gap-3 rounded-control border border-rule p-4"
      onSubmit={(event) => {
        event.preventDefault();
        run(putJson<FlexStatus>(API.flexSettings, { queryId: queryId.trim(), ...(token.trim() && { token: token.trim() }) }));
      }}
    >
      <div>
        <h3 className="font-bold text-ink">Account history (IBKR Flex)</h3>
        <p className="mt-1 max-w-prose text-2xs text-muted">Your account’s value for each day, which Performance needs for the real return and the Sharpe ratio. Updated every morning.</p>
      </div>
      <FlexHelp open={status?.configured === false} />
      <div className="flex flex-wrap gap-3">
        <label className="grid gap-1">
          <span className="text-2xs text-ink-2">Query ID</span>
          <input value={queryId} inputMode="numeric" onChange={(event) => setTypedId(event.target.value)} placeholder="123456" className="field w-40" />
        </label>
        <label className="grid w-80 max-w-full gap-1">
          <span className="text-2xs text-ink-2">Flex Web Service token</span>
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={status?.configured ? 'Saved, leave empty to keep it' : 'Generated in the Client Portal'}
            className="field w-full"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-baseline gap-3">
        <button type="submit" disabled={busy} className="btn btn-primary">
          Save and fetch
        </button>
        <button type="button" disabled={busy || !status?.configured} onClick={() => run(postJson<FlexStatus>(API.flexSync, {}))} className="btn btn-secondary">
          Fetch now
        </button>
        <button
          type="button"
          disabled={busy || !status?.configured}
          onClick={() => run(postJson<FlexStatus>(API.flexBackfill, {}))}
          title="Goes back to the account’s opening, one year at a time"
          className="btn btn-secondary"
        >
          Fetch the earlier years
        </button>
        {busy ? (
          <span className="text-2xs text-muted">IBKR is preparing the report: about a minute per year of history…</span>
        ) : (
          status?.lastSync && (
            <span className="text-2xs text-ink-2">
              {t('Last fetched on {when}.', { when: DATE_TIME.format(status.lastSync) })}{status.since && ` ${t('History since {day}.', { day: SINCE.format(status.since) })}`}
            </span>
          )
        )}
      </div>
      {(error ?? status?.error) && <p className="text-2xs text-critical-ink">{error ?? status?.error}</p>}
    </form>
  );
}

// How to create the query and its token at IBKR: open until a query is set, folded away after.
function FlexHelp({ open }: { open: boolean }) {
  return (
    <details open={open} className="text-2xs text-ink-2">
      <summary className="w-fit cursor-pointer text-sm text-set max-desk:py-3">How to set it up</summary>
      <ol className="mt-2 grid max-w-prose list-decimal gap-2 pl-5">
        <li>{'In IBKR’s Client Portal, open Performance & Reports, Flex Queries, then the + beside Activity Flex Query. Name the query.'}</li>
        <li>
          Add these three sections. In each, tick Select All, then Save.
          <dl className="mt-2 grid gap-2">
            {SECTIONS.map(({ name, use, fields }) => (
              <div key={name}>
                <dt className="font-bold text-ink">{name}</dt>
                <dd>{use}</dd>
                <dd className="text-muted">{t('Fields read: {fields}', { fields })}</dd>
              </div>
            ))}
          </dl>
        </li>
        <li>Set the rest as follows: Format XML, Period Last 365 Calendar Days, Date Format yyyyMMdd, Time Format HHmmss, Date/Time Separator semi-colon (;). Then Continue and Create.</li>
        <li>Note the query ID: the information icon beside its name shows it.</li>
        <li>On the same page, open Flex Web Service Configuration, turn the service on and generate a token. Pick the longest duration, one year, and leave the IP address empty.</li>
        <li>Paste both below. After that, only the token needs renewing, once a year.</li>
      </ol>
    </details>
  );
}
