import { useRef, useState, type DragEvent } from 'react';
import { API } from '../../../shared/api.ts';
import type { FortuneoFile, FortuneoImport, FortuneoReport, FortuneoStats, StatementBroker } from '../../../shared/schemas.ts';
import { deleteJson, errorText, postJson } from '../api.ts';
import { dateFormat, formatCount, formatFixed, formatMoney, formatPct, formatUnitPrice, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { LoadState, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { decodeStatement } from './fortuneo-files.ts';
import { Block, dash, RATIO_DECIMALS, Tile } from './performance-pieces.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';

// What each broker calls its two files, and how to get them.
const BROKER: Record<StatementBroker, { title: string; lead: string; files: string; kinds: Record<FortuneoFile['kind'], string>; empty: string }> = translated({
  fortuneo: {
    title: msg('PEA Fortuneo'),
    lead: msg('Lu dans les relevés Fortuneo, à part du compte IBKR : rien des deux n’est mélangé. Les positions sont comptées à leur coût, sans cours.'),
    files: msg('Exports CSV de Fortuneo : opérations sur titres, espèces.'),
    kinds: { titres: msg('Opérations sur titres'), cash: msg('Espèces'), standard: msg('Titres et espèces'), unknown: msg('Inconnu') },
    empty: msg('Aucun relevé. Exporte depuis Fortuneo l’historique des opérations de ton PEA, titres et espèces, au format CSV, puis dépose les fichiers ici ou choisis-les.'),
  },
  degiro: {
    title: 'DeGiro',
    lead: msg('Lu dans les exports DeGiro, à part du compte IBKR : rien des deux n’est mélangé. Les montants sont en euros, au taux de change de chaque opération ; les positions sont comptées à leur coût, sans cours.'),
    files: msg('Exports CSV de DeGiro, menu Activité : transactions, relevé de compte.'),
    kinds: { titres: msg('Transactions'), cash: msg('Compte'), standard: msg('Transactions et compte'), unknown: msg('Inconnu') },
    empty: msg('Aucun relevé. Exporte depuis DeGiro, menu Activité, les transactions et le relevé de compte au format CSV, puis dépose les fichiers ici ou choisis-les.'),
  },
});
const DAY = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });
const cell = 'px-2 py-2 text-right tabular-nums';
const head = `${cell} font-normal`;
const table = 'w-full border-collapse whitespace-nowrap';
const row = 'border-b border-rule';
type Notice = { text: string; tone: 'good' | 'critical' };

const day = (iso: string) => DAY.format(Date.parse(iso));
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
    const said = [added.length > 0 && t('{count} relevé importé.', { count: added.length }), known.length > 0 && t('Déjà importé : {names}.', { names: known.join(', ') })].filter(Boolean);
    if (said.length > 0) setNotice({ text: said.join(' '), tone: 'good' });
  }
  const remove = (id: string) =>
    deleteJson<FortuneoReport>(`${base}/files/${id}`).then(set, (failure: unknown) => setNotice({ text: errorText(failure), tone: 'critical' }));
  const dropped = (event: DragEvent) => {
    event.preventDefault();
    void importFiles([...event.dataTransfer.files]);
  };

  if (!report) return <LoadState error={error && t('Relevés non chargés : {error}', { error })} waiting={t('Chargement des relevés {broker}…', { broker: copy.title })} />;
  const money = (value: number, signed = false) => <Money value={value} currency={report.currency} signed={signed} />;
  const { totals, stats } = report;
  return (
    <div className="relative min-h-0 overflow-auto px-4 pt-5 pb-6 desk:px-8" onDragOver={(event) => event.preventDefault()} onDrop={dropped}>
      <div className="mx-auto grid max-w-4xl">
        <ViewHeader title={copy.title}>{copy.lead}</ViewHeader>
        <Block
          id="fortuneo-files"
          title={t('Relevés')}
          lead={copy.files}
          controls={
            <>
              <input
                ref={input}
                type="file"
                accept=".csv,text/csv"
                multiple
                className="hidden"
                aria-label={t('Relevés {broker}', { broker: copy.title })}
                onChange={(event) => {
                  if (event.target.files) void importFiles([...event.target.files]);
                  event.target.value = '';
                }}
              />
              {report.operations > 0 && (
                <a href={`${base}/operations.csv`} download className="btn btn-secondary btn-sm" title={t('Toutes les opérations des relevés, une fois chacune, par date, dans un CSV pour Excel')}>
                {t('Exporter en un CSV')}
                </a>
              )}
              <button type="button" disabled={busy !== null} onClick={() => input.current?.click()} className="btn btn-primary btn-sm">
                {busy ? t('Import de {name}…', { name: busy }) : t('Importer des relevés')}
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
                    <th className="py-2 pr-2 text-left font-normal">{t('Relevé')}</th>
                                      <th className="py-2 pr-2 text-left font-normal">{t('Contenu')}</th>
                                      <th className={head}>{t('Opérations')}</th>
                                      <th className="py-2 pr-2 text-left font-normal">{t('Période')}</th>
                                      <th className="py-2 pr-2 text-left font-normal">{t('Importé le')}</th>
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
                          {t('Retirer')}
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
            <Block id="fortuneo-summary" title={t('En tout')} lead={`${period(report.from, report.to)}, ${t('{count} opération', { count: report.operations })}.`}>
              <div className="grid content-start gap-0.5">
                <span className="text-2xs text-muted">{t('Résultat net')}</span>
                <span className={`text-4xl font-bold tabular-nums ${signClass(totals.net)}`}>{money(totals.net, true)}</span>
                <span className="text-2xs text-ink-2">{t('Ventes et dividendes, frais déduits. Les positions ouvertes, sans cours, ne comptent pas.')}</span>
              </div>
              <div className="grid grid-cols-2 gap-x-6 gap-y-5 desk:grid-cols-3">
                <Tile label={t('Résultat des ventes')} value={money(totals.realized, true)} hint={t('Ventes rapprochées des achats, premier entré premier sorti, frais déduits')} />
                <Tile label={t('Dividendes')} value={money(totals.dividends, true)} hint={t('Encaissés')} />
                <Tile label={t('Frais')} value={money(totals.fees)} hint={broker === 'degiro' ? t('Courtage, change et frais du compte') : t('Courtage et taxe sur les transactions')} />
                <Tile label={t('Dépôts nets')} value={money(totals.deposits - totals.withdrawals, true)} hint={t('{deposits} déposés, {withdrawals} retirés', { deposits: formatMoney(totals.deposits, report.currency), withdrawals: formatMoney(totals.withdrawals, report.currency) })} />
                <Tile label={t('Positions au coût')} value={money(report.invested)} hint={t('{count} ligne', { count: report.positions.length })} />
                <Tile label={t('Espèces')} value={report.cash === null ? dash : money(report.cash)} hint={report.cash === null ? (broker === 'degiro' ? t('Importe le relevé de compte') : t('Importe le relevé espèces')) : broker === 'degiro' ? t('Solde en euros du relevé de compte, chez DeGiro et flatex') : t('Versements et retraits, achats, ventes, taxes et dividendes')} />
              </div>
            </Block>

            <Block id="fortuneo-years" title={t('Année par année')} lead={t('Positions au coût en début et en fin d’année. Rendement : résultat net sur le capital engagé, positions de début plus dépôts.')}>
              <div className="overflow-x-auto">
                <table className={table}>
                  <thead className="text-2xs text-muted">
                    <tr className={row}>
                      <th className="py-2 pr-2 text-left font-normal">{t('Année')}</th>
                                        <th className={head}>{t('Début')}</th>
                                        <th className={head}>{t('Dépôts')}</th>
                                        <th className={head}>{t('Retraits')}</th>
                                        <th className={head}>{t('Fin')}</th>
                                        <th className={head}>{t('Ventes')}</th>
                                        <th className={head}>{t('Dividendes')}</th>
                                        <th className={head}>{t('Frais')}</th>
                                        <th className={head}>{t('Net')}</th>
                                        <th className={`${head} pr-0`}>{t('Rendement')}</th>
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

            <Block id="fortuneo-positions" title={t('Positions')} lead={t('Ce qui reste des achats, à son coût moyen, courtage et taxe compris.')}>
              {report.positions.length === 0 ? (
                <p className="text-ink-2">{t('Aucune position : tout a été vendu.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className={table}>
                    <thead className="text-2xs text-muted">
                      <tr className={row}>
                        <th className="py-2 pr-2 text-left font-normal">{t('Valeur')}</th>
                                          <th className={head}>{t('Quantité')}</th>
                                          <th className={head}>{t('Coût moyen')}</th>
                                          <th className={head}>{t('Montant')}</th>
                                          <th className="py-2 pl-2 text-left font-normal">{t('Depuis')}</th>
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

            <Block id="fortuneo-trades" title={t('Ventes')} lead={statsLead(stats)}>
              {report.trades.length === 0 ? (
                <p className="text-ink-2">{t('Aucune vente dans les relevés.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className={table}>
                    <thead className="text-2xs text-muted">
                      <tr className={row}>
                        <th className="py-2 pr-2 text-left font-normal">{t('Date de vente')}</th>
                                          <th className="py-2 pr-2 text-left font-normal">{t('Valeur')}</th>
                                          <th className={head}>{t('Quantité')}</th>
                                          <th className="py-2 pl-2 text-left font-normal">{t('Date d’achat')}</th>
                                          <th className={head}>{t('Coût')}</th>
                                          <th className={head}>{t('Produit')}</th>
                                          <th className={head}>{t('Résultat')}</th>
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
  if (trades === 0) return t('Chaque vente, rapprochée des achats qu’elle solde.');
  return [
    `${t('{count} vente', { count: trades })}, ${t('{count} gagnante', { count: wins })}${winRate === null ? '' : ` (${formatPct(winRate * 100, 0)})`}`,
    profitFactor === null ? null : t('profit factor {value}', { value: formatFixed(profitFactor, RATIO_DECIMALS) }),
    averageDays === null ? null : t('{days} de détention en moyenne', { days: t('{count} jour', { count: Math.round(averageDays) }) }),
  ]
    .filter(Boolean)
    .join(', ')
    .concat('.');
}
