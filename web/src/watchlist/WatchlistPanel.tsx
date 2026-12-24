import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { positionPnl, tickDecimals, tickRule } from '../../../shared/risk.ts';
import { rowKey, SCAN_CODES, SCAN_MARKETS, type Instrument, type OpenPosition, type Quote, type ScanCode, type ScanMarket, type ScanRow, type Watchlist } from '../../../shared/schemas.ts';
import { errorText, getJson } from '../api.ts';
import { formatFixed, formatPct, formatPrice, formatQty, NO_VALUE, signClass } from '../format.ts';
import { usePhone } from '../shell/use-phone.ts';
import { Cross, Dialog, Menu, NameDialog } from '../ui.tsx';
import type { Watchlists } from './use-watchlists.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { QUOTES_COPY } from '../../../shared/copy.ts';

const POLLED = msg('Cours relu chaque minute : Alpaca ne suit que 30 valeurs en continu, celles du graphique, des positions et des ordres d’abord.');

const LIST_MENU = 'watchlist-menu';
const columns = 'grid grid-cols-[minmax(0,1fr)_4.75rem_4rem_4rem] items-baseline gap-x-2';
// The ✕ at a row's end, shown while the row is pointed at.
// The % of a position needs no rate: only its amount would.
const NO_FX = { EUR: 1, USD: 1, HKD: 1 } as const;
const removeButton = 'absolute top-1/2 right-1 hidden -translate-y-1/2 rounded-control bg-aside px-1 text-muted group-hover:block hover:text-ink focus-visible:block';
const LIST_EXAMPLES = msg('Tech US, Europe, Swing de la semaine…');
const SECTION_EXAMPLES = msg('Semi-conducteurs, à surveiller, en position…');
const scanColumns = 'grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-baseline gap-x-2';
const SCANS: Record<ScanCode, string> = translated({
  TOP_PERC_GAIN: msg('Plus fortes hausses'),
  TOP_PERC_LOSE: msg('Plus fortes baisses'),
  MOST_ACTIVE: msg('Plus échangées'),
  HOT_BY_VOLUME: msg('Volume inhabituel'),
  HIGH_VS_52W_HL: msg('Près du plus haut sur un an'),
  LOW_VS_52W_HL: msg('Près du plus bas sur un an'),
});
const MARKETS: Record<ScanMarket, string> = translated({
  US: msg('États-Unis'),
  PARIS: msg('Euronext Paris'),
  XETRA: msg('Xetra'),
  HK: msg('Hong Kong'),
});

type Props = {
  lists: Watchlists;
  activeId: string | null;
  onActive: (id: string) => void;
  instruments: readonly Instrument[];
  quotes: Readonly<Record<string, Quote>>;
  positions: readonly OpenPosition[];
  current: string;
  onPick: (symbol: string) => void;
  onAdd: () => void;
  // On the Simulation: its scanner is Alpaca's screener, not IBKR's.
  simulated?: boolean;
};

type Naming = { kind: 'create' } | { kind: 'rename'; list: Watchlist } | { kind: 'section' } | { kind: 'rename-section'; id: string; title: string };

const NAMING: Record<Naming['kind'], { title: string; submit: string; placeholder: string }> = translated({
  create: { title: msg('Nouvelle watchlist'), submit: msg('Créer'), placeholder: LIST_EXAMPLES },
  rename: { title: msg('Renommer la watchlist'), submit: msg('Renommer'), placeholder: LIST_EXAMPLES },
  section: { title: msg('Nouvelle section'), submit: msg('Ajouter'), placeholder: SECTION_EXAMPLES },
  'rename-section': { title: msg('Renommer la section'), submit: msg('Renommer'), placeholder: SECTION_EXAMPLES },
});

export function WatchlistPanel({ lists, activeId, onActive, instruments, quotes, positions, current, onPick, onAdd, simulated = false }: Props) {
  const phone = usePhone();
  const [naming, setNaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<Watchlist | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  // The scanner shown in the list's place, the list open kept for its + buttons.
  const [scanning, setScanning] = useState(false);
  const all = lists.watchlists;
  if (!all) return <p className="px-4 py-6 text-muted">{lists.error ?? t('Chargement des watchlists…')}</p>;
  const list = all.find((l) => l.id === activeId) ?? all[0];
  if (!list) return null;

  const move = (from: number, to: number) => {
    if (from === to) return;
    const keys = list.rows.map(rowKey);
    const [moved] = keys.splice(from, 1);
    keys.splice(to, 0, moved!);
    void lists.reorder(list.id, keys).catch(() => undefined);
  };
  // Every row moves by dragging, sections too: a section heads the stocks under it until the next one.
  const dragProps = (index: number) => ({
    draggable: true,
    onDragStart: () => setDragged(index),
    onDragOver: (event: React.DragEvent) => {
      event.preventDefault();
      setOver(index);
    },
    onDragEnd: () => {
      setDragged(null);
      setOver(null);
    },
    onDrop: () => dragged !== null && move(dragged, index),
  });
  const dropMark = (index: number) => (over === index && dragged !== null && dragged !== index ? 'shadow-[inset_0_2px_0_var(--color-set)]' : '');
  // The main list opens on the open positions: there from the fill to the close, never removed by hand nor moved, and
  // shown there only, not again further down.
  const main = list.id === all[0]?.id;
  const held = main ? positions.filter((p) => p.qty !== 0).map((p) => p.symbol) : [];
  // A stock's row; `index` null for a position's, which neither moves nor leaves the list by hand.
  const stockRow = (symbol: string, index: number | null) => {
    const instrument = instruments.find((i) => i.symbol === symbol);
    const quote = quotes[symbol];
    const change = quote?.previousClose ? quote.last - quote.previousClose : null;
    const position = positions.find((p) => p.symbol === symbol);
    // A position's row tells its open gain or loss, in % of its cost.
    const gain = index === null && position ? positionPnl(position, quote?.last ?? position.marketPrice, NO_FX).pct : null;
    const latent = gain !== null && Number.isFinite(gain) ? gain : null;
    const price = (value: number) => (instrument ? formatPrice(value, tickRule(instrument)) : String(value));
    // The tick depends on the price level: a change takes the last price's, not the one of a stock at its value.
    const changeText = (value: number) => (instrument && quote ? formatFixed(value, tickDecimals(tickRule(instrument)(quote.last))) : String(value));
    return (
      <li
        key={symbol}
        {...(index === null ? {} : dragProps(index))}
        className={`group relative border-b border-l-2 border-b-rule ${symbol === current ? 'border-l-set bg-raised' : 'border-l-transparent'} ${index === null ? '' : dropMark(index)}`}
      >
        <button
          type="button"
          onClick={() => onPick(symbol)}
          className={`${columns} touch w-full content-center px-3 py-1.5 text-left hover:bg-raised max-desk:items-center`}
        >
          {/* On one line on the desk; on a phone the ticker, and what goes with it under it. */}
          <span className="flex min-w-0 items-center gap-1.5 max-desk:grid max-desk:grid-cols-[auto_minmax(0,1fr)] max-desk:gap-x-2.5 max-desk:gap-y-0">
            <StockLogo symbol={symbol} exchange={instrument?.exchange ?? ''} />
            <span className="font-bold text-ink">{symbol}</span>
            <span className="contents max-desk:flex max-desk:min-w-0 max-desk:gap-1.5">
              {position && <span className="text-2xs tabular-nums text-ink-2">{formatQty(position.qty, true)}</span>}
              {latent !== null && (
                <span className={`text-2xs whitespace-nowrap tabular-nums ${signClass(latent)}`}>{formatPct(latent, 1, true)}</span>
              )}
              <span className={`truncate text-2xs text-muted ${position ? 'max-desk:hidden' : ''}`}>{instrument?.name}</span>
            </span>
          </span>
          {/* A stock without a price in the Simulation on real prices says so (priced once Alpaca answers again, when
              it was down as the account opened); one read each minute, past the stream's limit, is underlined. */}
          {instrument?.quotes === 'unavailable' && !quote ? (
            <span title={QUOTES_COPY.unavailable ?? undefined} className="text-right text-2xs text-muted">
              {t('Indisponible')}
            </span>
          ) : (
            <span title={quote?.polled ? t(POLLED) : undefined} className={`text-right tabular-nums text-ink ${quote?.polled ? 'underline decoration-muted decoration-dotted' : ''}`}>
              {quote ? price(quote.last) : NO_VALUE}
            </span>
          )}
          {/* The day's change in the gains' green or the losses' red, its sign written too. */}
          <span className={`text-right tabular-nums ${change === null ? 'text-ink-2' : signClass(change)}`}>
            {change === null ? NO_VALUE : `${change > 0 ? '+' : ''}${changeText(change)}`}
          </span>
          <span className={`text-right tabular-nums ${change === null || !quote?.previousClose ? 'text-ink-2' : signClass(change)}`}>
            {change === null || !quote?.previousClose ? NO_VALUE : formatPct((change / quote.previousClose) * 100, 2, true)}
          </span>
        </button>
        {index !== null && (
          <button
            type="button"
            aria-label={t('Retirer {symbol} de {list}', { symbol, list: list.name })}
                                title={t('Retirer {symbol} de la watchlist', { symbol })}
            onClick={() => void lists.removeItem(list.id, symbol).catch(() => undefined)}
            className={removeButton}
          >
            <Cross />
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-rule px-3 py-2">
        <Menu
          id={LIST_MENU}
          label={t('Changer de watchlist')}
          button={
            <>
              <span className="max-w-48 truncate font-bold text-ink">{scanning ? t('Scanner') : list.name}</span>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </>
          }
        >
          <div role="menu" aria-label={t('Watchlists')} className="grid">
            {all.map((l) => (
              <button
                key={l.id}
                type="button"
                role="menuitemradio"
                aria-checked={!scanning && l.id === list.id}
                popoverTarget={LIST_MENU}
                popoverTargetAction="hide"
                onClick={() => {
                  setScanning(false);
                  onActive(l.id);
                }}
                className={`flex items-baseline justify-between gap-4 rounded-control px-2 py-1.5 text-left hover:bg-raised ${!scanning && l.id === list.id ? 'text-set' : 'text-ink-2'}`}
              >
                <span className="truncate">{l.name}</span>
                <span className="text-2xs tabular-nums text-muted">{l.symbols.length}</span>
              </button>
            ))}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={scanning}
              popoverTarget={LIST_MENU}
              popoverTargetAction="hide"
              onClick={() => setScanning(true)}
              title={simulated ? t('Le screener d’Alpaca : des valeurs hors de tes listes') : t('Le scanner d’IBKR : des valeurs hors de tes listes')}
              className={`flex items-baseline justify-between gap-4 rounded-control px-2 py-1.5 text-left hover:bg-raised ${scanning ? 'text-set' : 'text-ink-2'}`}
            >
              {t('Scanner')}
              <span className="text-2xs text-muted">{simulated ? 'Alpaca' : 'IBKR'}</span>
            </button>
            <span className="my-1 h-px bg-rule" aria-hidden="true" />
            {[
              { label: t('Ajouter une section'), run: () => setNaming({ kind: 'section' }) },
                              { label: t('Nouvelle watchlist'), run: () => setNaming({ kind: 'create' }) },
                              { label: t('Renommer la watchlist'), run: () => setNaming({ kind: 'rename', list }) },
                              ...(all.length > 1 ? [{ label: t('Supprimer la watchlist'), run: () => setDeleting(list) }] : []),
              // The stock on screen, for a finger: no cross shows at the end of a row that nothing points at.
              ...(phone && list.symbols.includes(current) ? [{ label: t('Retirer {symbol} de la watchlist', { symbol: current }), run: () => void lists.removeItem(list.id, current).catch(() => undefined) }] : []),
            ].map((action) => (
              <button
                key={action.label}
                type="button"
                role="menuitem"
                popoverTarget={LIST_MENU}
                popoverTargetAction="hide"
                onClick={action.run}
                className="rounded-control px-2 py-1.5 text-left text-ink-2 hover:bg-raised hover:text-ink"
              >
                {action.label}
              </button>
            ))}
          </div>
        </Menu>
        {!scanning && (
          <button
            type="button"
            onClick={onAdd}
            title={t('Ajouter une valeur à cette watchlist')}
            className="touch ml-auto flex h-7 items-center gap-1 rounded-control px-2 text-ink-2 hover:bg-raised hover:text-ink"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            {t('Ajouter')}
          </button>
        )}
      </div>

      {scanning ? (
        <ScannerList lists={lists} list={list} instruments={instruments} current={current} onPick={onPick} />
      ) : (
        <>
          <div className={`${columns} border-b border-rule px-3 py-1.5 text-2xs text-muted`}>
            <span>{t('Valeur')}</span>
                        <span className="text-right">{t('Dernier')}</span>
                        <span className="text-right">{t('Var.')}</span>
                        <span className="text-right">{t('Var. %')}</span>
          </div>

          {/* On a phone the positions scroll away with the list, which they would leave no room; on the desk they stay above it. */}
          <div className="max-desk:min-h-0 max-desk:overflow-y-auto max-desk:pb-20 desk:contents">
            {main && (
              <ul aria-label={t('Positions en cours')}>
                <li
                  className="flex items-baseline justify-between border-b border-rule bg-aside px-3 pt-3 pb-1 text-2xs font-bold text-ink"
                  title={t('Une valeur en sort à la clôture de sa position')}
                >
                  {t('Positions en cours')}
                  <span className="font-normal tabular-nums text-muted">{held.length}</span>
                </li>
                {held.length === 0 ? (
                  <li className="border-b border-rule px-3 py-1.5 text-2xs text-muted">{t('Aucune position')}</li>
                ) : (
                  held.map((symbol) => stockRow(symbol, null))
                )}
                <li aria-hidden="true" className="h-px bg-rule-strong" />
              </ul>
            )}
            {list.rows.length === 0 ? (
              <p className="px-4 py-6 text-ink-2">{t('Watchlist vide : ajoute une valeur, ou tape son nom sur le graphique.')}</p>
            ) : (
              <ul aria-label={t('Valeurs de {list}', { list: list.name })} className="desk:min-h-0 desk:overflow-y-auto">
                {list.rows.map((row, index) => {
                  if (row.kind === 'section') {
                    return (
                      <li key={rowKey(row)} {...dragProps(index)} className={`group relative border-b border-rule bg-aside ${dropMark(index)}`}>
                        <button
                          type="button"
                          onDoubleClick={() => setNaming({ kind: 'rename-section', id: row.id, title: row.title })}
                          title={t('Double-clic pour renommer la section')}
                          className="w-full px-3 pt-3 pb-1 text-left text-2xs font-bold text-ink-2"
                        >
                          {row.title}
                        </button>
                        <button
                          type="button"
                          aria-label={t('Retirer la section {title}', { title: row.title })}
                                                  title={t('Retirer la section : ses valeurs restent dans la watchlist')}
                          onClick={() => void lists.removeSection(list.id, row.id).catch(() => undefined)}
                          className={removeButton}
                        >
                          <Cross />
                        </button>
                      </li>
                    );
                  }
                  return held.includes(row.symbol) ? null : stockRow(row.symbol, index);
                })}
              </ul>
            )}
          </div>
          {lists.error && (
            <p role="alert" className="px-3 py-2 text-2xs text-critical-ink">
              {lists.error}
            </p>
          )}
        </>
      )}

      {naming && (
        <NameDialog
          open
          {...NAMING[naming.kind]}
          initial={naming.kind === 'rename' ? naming.list.name : naming.kind === 'rename-section' ? naming.title : ''}
          onClose={() => setNaming(null)}
          onSave={async (name) => {
            switch (naming.kind) {
              case 'rename':
                return lists.rename(naming.list.id, name);
              case 'section':
                return lists.addSection(list.id, name);
              case 'rename-section':
                return lists.renameSection(list.id, naming.id, name);
              case 'create': {
                const next = await lists.create(name);
                const created = next.watchlists.find((l) => !all.some((known) => known.id === l.id));
                if (created) onActive(created.id);
                return;
              }
              default: {
                const unknown: never = naming;
                return unknown;
              }
            }
          }}
        />
      )}
      <Dialog open={deleting !== null} label={t('Supprimer la watchlist')} onClose={() => setDeleting(null)} className="mt-[20vh] w-[min(380px,calc(100vw-32px))]">
        {deleting && (
          <div className="grid gap-3 p-4">
            <p className="text-ink-2">
              {t('Supprimer « {name} » et ses {count} valeurs ? Les valeurs restent dans tes autres watchlists.', { name: deleting.name, count: deleting.symbols.length })}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleting(null)} className="btn btn-secondary">
                {t('Garder')}
              </button>
              <button
                type="button"
                onClick={() => {
                  void lists.remove(deleting.id).then(() => onActive(all.find((l) => l.id !== deleting.id)!.id), () => undefined);
                  setDeleting(null);
                }}
                className="btn btn-danger"
              >
                {t('Supprimer')}
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

// IBKR's scanner in the list's place: a scan on a market, its stocks ranked. A click opens one's chart (followed first,
// in no list), + adds it to the list open.
function ScannerList({ lists, list, instruments, current, onPick }: { lists: Watchlists; list: Watchlist; instruments: readonly Instrument[]; current: string; onPick: (symbol: string) => void }) {
  const [scan, setScan] = useState<ScanCode>('TOP_PERC_GAIN');
  const [market, setMarket] = useState<ScanMarket>('US');
  const [found, setFound] = useState<{ key: string; rows: ScanRow[] } | { key: string; error: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${scan}|${market}`;

  useEffect(() => {
    let cancelled = false;
    getJson<ScanRow[]>(`${API.scanner}?scan=${scan}&market=${market}`).then(
      (rows) => !cancelled && setFound({ key, rows }),
      (failure: unknown) => !cancelled && setFound({ key, error: errorText(failure) }),
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  const answer = found?.key === key ? found : null;
  const act = (run: () => Promise<unknown>) => {
    setError(null);
    run().catch((failure: unknown) => setError(errorText(failure)));
  };
  const open = (row: ScanRow) =>
    act(async () => {
      if (!instruments.some((i) => i.symbol === row.symbol)) await lists.follow(row.symbol);
      onPick(row.symbol);
    });

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex gap-2 border-b border-rule px-3 py-2">
        <select aria-label={t('Scan')} value={scan} onChange={(event) => setScan(event.target.value as ScanCode)} className="field min-w-0 flex-1 py-1 text-2xs">
          {SCAN_CODES.map((code) => (
            <option key={code} value={code}>
              {SCANS[code]}
            </option>
          ))}
        </select>
        <select aria-label={t('Marché')} value={market} onChange={(event) => setMarket(event.target.value as ScanMarket)} className="field py-1 text-2xs">
          {SCAN_MARKETS.map((place) => (
            <option key={place} value={place}>
              {MARKETS[place]}
            </option>
          ))}
        </select>
      </div>
      {!answer ? (
        <p className="px-4 py-6 text-muted">{t('Scan en cours…')}</p>
      ) : 'error' in answer ? (
        <p role="alert" className="px-4 py-6 text-critical-ink">
          {answer.error}
        </p>
      ) : answer.rows.length === 0 ? (
        <p className="px-4 py-6 text-ink-2">{t('Aucune valeur pour ce scan.')}</p>
      ) : (
        <ul aria-label={t('Résultats du scan')} className="min-h-0 overflow-y-auto max-desk:pb-20">
          {answer.rows.map((row) => (
            <li key={row.symbol} className={`relative border-b border-l-2 border-b-rule ${row.symbol === current ? 'border-l-set bg-raised' : 'border-l-transparent'}`}>
              <button type="button" onClick={() => open(row)} title={t('Ouvrir le graphique de {symbol}', { symbol: row.symbol })} className={`${scanColumns} w-full py-1.5 pr-8 pl-3 text-left hover:bg-raised`}>
                <span className="text-right text-2xs tabular-nums text-muted">{row.rank}</span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <StockLogo symbol={row.symbol} exchange={row.exchange} />
                  <span className="font-bold text-ink">{row.symbol}</span>
                  <span className="truncate text-2xs text-muted">{row.name}</span>
                </span>
                <span className="text-2xs whitespace-nowrap text-ink-2">
                  {row.exchange} · {row.currency}
                </span>
              </button>
              {list.symbols.includes(row.symbol) ? (
                <span title={t('Dans {list}', { list: list.name })} className="absolute top-1/2 right-2 -translate-y-1/2 text-2xs text-muted">
                  ✓
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={t('Ajouter {symbol} à {list}', { symbol: row.symbol, list: list.name })}
                  title={t('Ajouter {symbol} à {list}', { symbol: row.symbol, list: list.name })}
                  onClick={() => act(() => lists.add(list.id, row))}
                  className="absolute top-1/2 right-1 -translate-y-1/2 rounded-control px-1.5 text-ink-2 hover:bg-aside hover:text-ink"
                >
                  +
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="px-3 py-2 text-2xs text-critical-ink">
          {error}
        </p>
      )}
    </div>
  );
}

// The company's logo, on a white disc as on TradingView: a dark logo stays seen on the dark theme. None known, the
// ticker's first letters.
function StockLogo({ symbol, exchange }: { symbol: string; exchange: string }) {
  const [missing, setMissing] = useState(false);
  if (missing) {
    return (
      <span aria-hidden="true" className="grid size-[18px] shrink-0 place-items-center rounded-full bg-raised text-[9px] font-bold text-ink-2 max-desk:row-span-2 max-desk:size-7 max-desk:self-center max-desk:text-[11px]">
        {symbol.slice(0, 2)}
      </span>
    );
  }
  return (
    <img
      src={`${API.logos}/${encodeURIComponent(symbol)}?exchange=${encodeURIComponent(exchange)}`}
      alt=""
      width={18}
      height={18}
      loading="lazy"
      onError={() => setMissing(true)}
      className="size-[18px] shrink-0 rounded-full bg-white object-contain max-desk:row-span-2 max-desk:size-7 max-desk:self-center"
    />
  );
}
