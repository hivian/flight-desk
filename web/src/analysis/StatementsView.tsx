import { useRef, useState, type DragEvent } from 'react';
import { API } from '../../../shared/api.ts';
import type { FortuneoFile, FortuneoImport, FortuneoReport, FortuneoStats, StatementBroker } from '../../../shared/schemas.ts';
import { deleteJson, errorText, postJson } from '../api.ts';
import { dateFormat, dayFormat, formatCount, formatFixed, formatMoney, formatPct, formatUnitPrice, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { LoadState, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { decodeStatement } from './fortuneo-files.ts';
import { Block, dash, RATIO_DECIMALS, Tile } from './performance-pieces.tsx';
import { t } from '../../../shared/text.ts';

// What each broker calls its two files, and how to get them.
const BROKER: Record<StatementBroker, { title: string; lead: string; files: string; kinds: Record<FortuneoFile['kind'], string>; empty: string }> = {
  fortuneo: {
    title: 'Fortuneo PEA',
    lead: 'Read from your Fortuneo statements, kept apart from the IBKR account. Positions are counted at cost, not at today’s price.',
    files: 'Fortuneo CSV exports: securities operations, cash.',
    kinds: { titres: 'Securities operations', cash: 'Cash', standard: 'Securities and cash', unknown: 'Unknown' },
    empty: 'No statement yet. From Fortuneo, export your PEA’s operations (securities and cash) as CSV, then drop the files here or pick them.',
  },
  degiro: {
    title: 'DeGiro',
    lead: 'Read from your DeGiro exports, kept apart from the IBKR account. Amounts are in euros, at each operation’s exchange rate; positions are counted at cost, not at today’s price.',
    files: 'DeGiro CSV exports, Activity menu: transactions, account statement.',
    kinds: { titres: 'Transactions', cash: 'Account', standard: 'Transactions and account', unknown: 'Unknown' },
    empty: 'No statement yet. From DeGiro’s Activity menu, export the transactions and the account statement as CSV, then drop the files here or pick them.',
  },
};
const DAY = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
const cell = 'px-2 py-2 text-right tabular-nums';
const head = `${cell} font-normal`;
const table = 'w-full border-collapse whitespace-nowrap';
const row = 'border-b border-rule';
type Notice = { text: string; tone: 'good' | 'critical' };

const day = dayFormat({ day: 'numeric', month: 'short', year: 'numeric' }).format;
const period = (from: string | null, to: string | null) => (from && to ? (from === to ? day(from) : `${day(from)} – ${day(to)}`) : dash);

// An account read from its broker's statements and nothing else: imported here, kept apart from the IBKR account.
export function StatementsView({ broker }: { broker: StatementBroker }) {
  const copy = BROKER[broker];
  const base = `${API.statements}/${broker}`;
  const { data: report, error, set } = useEngineData<FortuneoReport>(base);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // The files copied out of their list: the input's list empties once the input is reset for the next choice.
  async function importFiles(files: readonly File[]) {
    setNotice(null);
    const added: string[] = [];
    const known: string[] = [];
    for (const file of files) {
      setBusy(file.name);
      try {
        const outcome = await postJson<FortuneoImport>(`${base}/files`, { name: file.name, content: decodeStatement(await file.arrayBuffer()) });
        set(outcome.report);
        (outcome.added ? added : known).push(file.name);
      } catch (failure) {
        setNotice({ text: errorText(failure), tone: 'critical' });
        setBusy(null);
        return;
      }
    }
    setBusy(null);
    const said = [added.length > 0 && t('{count} statements imported.', { count: added.length }), known.length > 0 && t('Already imported: {names}.', { names: known.join(', ') })].filter(Boolean);
    if (said.length > 0) setNotice({ text: said.join(' '), tone: 'good' });
  }
  const remove = (id: string) =>
    deleteJson<FortuneoReport>(`${base}/files/${id}`).then(set, (failure: unknown) => setNotice({ text: errorText(failure), tone: 'critical' }));
  const dropped = (event: DragEvent) => {
    event.preventDefault();
    void importFiles([...event.dataTransfer.files]);
  };

  if (!report) return <LoadState error={error && t('Statements not loaded: {error}', { error })} waiting={t('Loading the {broker} statements…', { broker: copy.title })} />;
  const money = (value: number, signed = false) => <Money value={value} currency={report.currency} signed={signed} />;
  const { totals, stats } = report;
  return (
    <div className="relative min-h-0 overflow-auto px-4 pt-5 pb-6 desk:px-8" onDragOver={(event) => event.preventDefault()} onDrop={dropped}>
      <div className="mx-auto grid max-w-4xl">
        <ViewHeader title={copy.title}>{copy.lead}</ViewHeader>
        <Block
          id="fortuneo-files"
          title="Statements"
          lead={copy.files}
          controls={
            <>
              <input
                ref={input}
                type="file"
                accept=".csv,text/csv"
                multiple
                className="hidden"
                aria-label={t('{broker} statements', { broker: copy.title })}
                onChange={(event) => {
                  if (event.target.files) void importFiles([...event.target.files]);
                  event.target.value = '';
                }}
              />
              {report.operations > 0 && (
                <a href={`${base}/operations.csv`} download className="btn btn-secondary btn-sm" title="Every operation by date, without duplicates, in a CSV for Excel">
                Export as one CSV
                </a>
              )}
              <button type="button" disabled={busy !== null} onClick={() => input.current?.click()} className="btn btn-primary btn-sm">
                {busy ? t('Importing {name}…', { name: busy }) : 'Import statements'}
              </button>
            </>
          }
        >
          {notice && (
            <p role="status" className={notice.tone === 'critical' ? 'text-critical-ink' : 'text-ink-2'}>
              {notice.text}
            </p>
          )}
          {report.files.length === 0 ? (
            <p className="max-w-prose text-ink-2">{copy.empty}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className={table}>
                <thead className="text-2xs text-muted">
                  <tr className={row}>
                    <th className="py-2 pr-2 text-left font-normal">Statement</th>
                                      <th className="py-2 pr-2 text-left font-normal">Content</th>
                                      <th className={head}>Operations</th>
                                      <th className="py-2 pr-2 text-left font-normal">Period</th>
                                      <th className="py-2 pr-2 text-left font-normal">Imported on</th>
                    <th className={`${head} pr-0`} />
                  </tr>
                </thead>
                <tbody>
                  {report.files.map((file) => (
                    <tr key={file.id} className={row}>
                      <td className="max-w-64 truncate py-2 pr-2 text-ink">{file.name}</td>
                      <td className="py-2 pr-2 text-ink-2">{copy.kinds[file.kind]}</td>
                      <td className={cell}>{formatCount(file.rows)}</td>
                      <td className="py-2 pr-2 text-ink-2">{period(file.from, file.to)}</td>
                      <td className="py-2 pr-2 text-ink-2">{DAY.format(file.importedAt)}</td>
                      <td className={`${cell} pr-0`}>
                        <button type="button" onClick={() => void remove(file.id)} className="btn btn-secondary btn-sm hover:!border-critical hover:!text-critical-ink">
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {report.warnings.length > 0 && (
            <ul className="grid gap-1 text-2xs text-warning">
              {report.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </Block>

        {report.operations > 0 && (
          <>
            <Block id="fortuneo-summary" title="In all" lead={`${period(report.from, report.to)}, ${t('{count} operations', { count: report.operations })}.`}>
              <div className="grid content-start gap-0.5">
                <span className="text-2xs text-muted">Net result</span>
                <span className={`text-4xl font-bold tabular-nums ${signClass(totals.net)}`}>{money(totals.net, true)}</span>
                <span className="text-2xs text-ink-2">Sales and dividends, fees deducted. Open positions, without prices, do not count.</span>
              </div>
              <div className="grid grid-cols-2 gap-x-6 gap-y-5 desk:grid-cols-3">
                <Tile label="Sales result" value={money(totals.realized, true)} hint="Sales matched to purchases, first in first out, fees deducted" />
                <Tile label="Dividends" value={money(totals.dividends, true)} hint="Received" />
                <Tile label="Fees" value={money(totals.fees)} hint={broker === 'degiro' ? 'Brokerage, FX and account fees' : 'Brokerage and transaction tax'} />
                <Tile label="Net deposits" value={money(totals.deposits - totals.withdrawals, true)} hint={t('{deposits} deposited, {withdrawals} withdrawn', { deposits: formatMoney(totals.deposits, report.currency), withdrawals: formatMoney(totals.withdrawals, report.currency) })} />
                <Tile label="Positions at cost" value={money(report.invested)} hint={t('{count} lines', { count: report.positions.length })} />
                <Tile label="Cash" value={report.cash === null ? dash : money(report.cash)} hint={report.cash === null ? (broker === 'degiro' ? 'Import the account statement' : 'Import the cash statement') : broker === 'degiro' ? 'Euro balance of the account statement, at DeGiro and flatex' : 'Deposits and withdrawals, buys, sales, taxes and dividends'} />
              </div>
            </Block>

            <Block id="fortuneo-years" title="Year by year" lead="Start and End: positions at cost. Return: net result divided by the starting positions plus deposits.">
              <div className="overflow-x-auto">
                <table className={table}>
                  <thead className="text-2xs text-muted">
                    <tr className={row}>
                      <th className="py-2 pr-2 text-left font-normal">Year</th>
                                        <th className={head}>Start</th>
                                        <th className={head}>Deposits</th>
                                        <th className={head}>Withdrawals</th>
                                        <th className={head}>End</th>
                                        <th className={head}>Sales</th>
                                        <th className={head}>Dividends</th>
                                        <th className={head}>Fees</th>
                                        <th className={head}>Net</th>
                                        <th className={`${head} pr-0`}>Return</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.years.map((y) => (
                      <tr key={y.year} className={row}>
                        <th scope="row" className="py-2 pr-2 text-left font-bold text-ink">
                          {y.year}
                        </th>
                        <td className={cell}>{money(y.start)}</td>
                        <td className={cell}>{y.deposits === 0 ? <span className="text-muted">{dash}</span> : money(y.deposits, true)}</td>
                        <td className={cell}>{y.withdrawals === 0 ? <span className="text-muted">{dash}</span> : money(-y.withdrawals, true)}</td>
                        <td className={cell}>{money(y.end)}</td>
                        <td className={`${cell} ${signClass(y.realized)}`}>{money(y.realized, true)}</td>
                        <td className={cell}>{y.dividends === 0 ? <span className="text-muted">{dash}</span> : money(y.dividends, true)}</td>
                        <td className={cell}>{money(y.fees)}</td>
                        <td className={`${cell} font-bold ${signClass(y.net)}`}>{money(y.net, true)}</td>
                        <td className={`${cell} pr-0`}>{y.simple === null ? <span className="text-muted">{dash}</span> : <span className={signClass(y.simple)}>{formatPct(y.simple * 100, 2, true)}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Block>

            <Block id="fortuneo-positions" title="Positions" lead="What is left of the purchases, at its average cost, brokerage and tax included.">
              {report.positions.length === 0 ? (
                <p className="text-ink-2">No position: everything was sold.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className={table}>
                    <thead className="text-2xs text-muted">
                      <tr className={row}>
                        <th className="py-2 pr-2 text-left font-normal">Symbol</th>
                                          <th className={head}>Quantity</th>
                                          <th className={head}>Average cost</th>
                                          <th className={head}>Amount</th>
                                          <th className="py-2 pl-2 text-left font-normal">Since</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.positions.map((p) => (
                        <tr key={p.symbol} className={row}>
                          <th scope="row" className="py-2 pr-2 text-left font-bold text-ink">
                            {p.symbol}
                          </th>
                          <td className={cell}>{formatCount(p.qty)}</td>
                          <td className={cell}>{formatUnitPrice(p.avgCost, report.currency)}</td>
                          <td className={cell}>{money(p.cost)}</td>
                          <td className="py-2 pl-2 text-ink-2">{day(p.since)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Block>

            <Block id="fortuneo-trades" title="Sales" lead={statsLead(stats)}>
              {report.trades.length === 0 ? (
                <p className="text-ink-2">No sale in the statements.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className={table}>
                    <thead className="text-2xs text-muted">
                      <tr className={row}>
                        <th className="py-2 pr-2 text-left font-normal">Sale date</th>
                                          <th className="py-2 pr-2 text-left font-normal">Symbol</th>
                                          <th className={head}>Quantity</th>
                                          <th className="py-2 pl-2 text-left font-normal">Buy date</th>
                                          <th className={head}>Cost</th>
                                          <th className={head}>Proceeds</th>
                                          <th className={head}>Result</th>
                        <th className={`${head} pr-0`}>%</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.trades.map((t, i) => (
                        <tr key={`${t.symbol}-${t.closedOn}-${i}`} className={row}>
                          <td className="py-2 pr-2 text-ink-2">{day(t.closedOn)}</td>
                          <th scope="row" className="py-2 pr-2 text-left font-bold text-ink">
                            {t.symbol}
                          </th>
                          <td className={cell}>{formatCount(t.qty)}</td>
                          <td className="py-2 pl-2 text-ink-2">{day(t.openedOn)}</td>
                          <td className={cell}>{money(t.cost)}</td>
                          <td className={cell}>{money(t.proceeds)}</td>
                          <td className={`${cell} font-bold ${signClass(t.pnl)}`}>{money(t.pnl, true)}</td>
                          <td className={`${cell} pr-0 ${signClass(t.pnl)}`}>{t.cost > 0 ? formatPct((t.pnl / t.cost) * 100, 1, true) : dash}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Block>
          </>
        )}
      </div>
    </div>
  );
}

// What the sales made, in a line: how many, how many won, the profit factor, the holding time.
function statsLead({ trades, wins, winRate, profitFactor, averageDays }: FortuneoStats): string {
  if (trades === 0) return 'Each sale, matched to the purchases it closes.';
  return [
    `${t('{count} sales', { count: trades })}, ${t('{count} winning', { count: wins })}${winRate === null ? '' : ` (${formatPct(winRate * 100, 0)})`}`,
    profitFactor === null ? null : t('profit factor {value}', { value: formatFixed(profitFactor, RATIO_DECIMALS) }),
    averageDays === null ? null : t('{days} held on average', { days: t('{count} days', { count: Math.round(averageDays) }) }),
  ]
    .filter(Boolean)
    .join(', ')
    .concat('.');
}
