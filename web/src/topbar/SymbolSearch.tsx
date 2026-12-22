import { useEffect, useState, type KeyboardEvent } from 'react';
import { API } from '../../../shared/api.ts';
import { futureRoots } from '../../../shared/index-futures.ts';
import { indexTicker, continuousRoot, cryptoTicker, type Account, type Instrument, type SymbolMatch } from '../../../shared/schemas.ts';
import { errorText, getJson } from '../api.ts';
import { positionPnlLabel } from '../chart/account-lines.ts';
import { formatQty } from '../format.ts';
import { Dialog, SearchIcon } from '../ui.tsx';
import { t } from '../../../shared/i18n.ts';

const SEARCH_DELAY_MS = 300;
const LIST_ID = 'symbol-search-list';
const optionId = (index: number) => `symbol-search-${index}`;

type Row = { kind: 'followed'; instrument: Instrument; held: boolean } | { kind: 'found'; match: SymbolMatch };
type Found = { query: string; matches: SymbolMatch[] } | { query: string; error: string };

type Stock = Pick<SymbolMatch, 'symbol' | 'currency' | 'exchange'>;

type Props = {
  open: boolean;
  initialQuery: string;
  // open: a followed stock opens its chart, a new one joins the list first. add: whatever is chosen joins the list.
  mode: 'open' | 'add';
  listName: string;
  current: string;
  instruments: readonly Instrument[];
  account: Account | null;
  onPick: (symbol: string) => void;
  onAddToList: (stock: Stock) => Promise<unknown>;
  onClose: () => void;
};

export function SymbolSearch(props: Props) {
  return (
    <Dialog open={props.open} label={props.mode === 'add' ? t('Ajouter à {list}', { list: props.listName }) : t('Rechercher une valeur')} onClose={props.onClose} className="mt-[9vh] w-[min(680px,calc(100vw-32px))]">
      <SearchPanel {...props} />
    </Dialog>
  );
}

// Exact ticker first (a cash index by its ticker counts as one: SPX.IND for « spx »), then tickers that start with
// what was typed, then names that contain it.
export const rank = (query: string, symbol: string) => (symbol === query || indexTicker(symbol) === query || cryptoTicker(symbol) === query ? 0 : symbol.startsWith(query) ? 1 : 2);

function SearchPanel({ initialQuery, mode, listName, current, instruments, account, onPick, onAddToList, onClose }: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wanted = query.trim().toUpperCase();

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      getJson<SymbolMatch[]>(`${API.symbols}?q=${encodeURIComponent(wanted)}`).then(
        (matches) => !cancelled && setFound({ query: wanted, matches }),
        (failure: unknown) => !cancelled && setFound({ query: wanted, error: errorText(failure) }),
      );
    }, SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [wanted]);

  const positions = account?.positions ?? [];
  const futures = futureRoots(wanted);
  const answer = found && found.query === wanted ? found : null;
  const matches = answer && 'matches' in answer ? answer.matches : [];
  // A followed stock fits by its ticker or name, or because the broker's answer names it (an ISIN names no ticker).
  const fits = (i: { symbol: string; name: string; exchange: string }) =>
    !wanted ||
    i.symbol.startsWith(wanted) ||
    i.name.toUpperCase().includes(wanted) ||
    futures.includes(continuousRoot(i.symbol) ?? '') ||
    matches.some((m) => m.symbol === i.symbol && m.exchange === i.exchange);
  const byRank = <T extends { symbol: string }>(list: T[]) => list.sort((a, b) => rank(wanted, a.symbol) - rank(wanted, b.symbol));
  const followed = byRank(instruments.filter(fits)).map(
    (instrument): Row => ({ kind: 'followed', instrument, held: positions.some((p) => p.symbol === instrument.symbol) }),
  );
  const held = followed.filter((row) => row.kind === 'followed' && row.held);
  const watched = followed.filter((row) => row.kind === 'followed' && !row.held);
  const others: Row[] = wanted
    ? matches.filter((m) => !instruments.some((i) => i.symbol === m.symbol && i.exchange === m.exchange)).map((match) => ({ kind: 'found', match }))
    : [];
  const rows = [...held, ...watched, ...others];
  const activeIndex = Math.min(active, Math.max(rows.length - 1, 0));

  useEffect(() => {
    document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const choose = async (row: Row | undefined) => {
    if (!row || busy) return;
    if (row.kind === 'followed' && mode === 'open') {
      onPick(row.instrument.symbol);
      return onClose();
    }
    const stock = row.kind === 'followed' ? row.instrument : row.match;
    setBusy(stock.symbol);
    setError(null);
    try {
      await onAddToList(stock);
      if (mode === 'open') onPick(stock.symbol);
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 };
    const move = moves[event.key];
    if (move !== undefined) {
      event.preventDefault();
      setActive((activeIndex + move + rows.length) % Math.max(rows.length, 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      void choose(rows[activeIndex]);
    }
  };

  // Each row's place in `rows`, the order the arrows move through.
  const section = (title: string, list: Row[]) =>
    list.length > 0 && (
      <li role="presentation">
        <p className="px-4 pt-3 pb-1 text-2xs text-muted">{title}</p>
        <ul role="presentation">
          {list.map((row) => {
            const i = rows.indexOf(row);
            return (
              <ResultRow
                key={row.kind === 'followed' ? row.instrument.symbol : `${row.match.symbol}:${row.match.exchange}`}
                id={optionId(i)}
                row={row}
                active={i === activeIndex}
                current={row.kind === 'followed' && row.instrument.symbol === current}
                account={account}
                busy={busy === (row.kind === 'found' ? row.match.symbol : row.instrument.symbol)}
                adding={mode === 'add' || row.kind === 'found'}
                onHover={() => setActive(i)}
                onChoose={() => void choose(row)}
              />
            );
          })}
        </ul>
      </li>
    );

  const searching = wanted !== '' && answer === null;
  return (
    <div className="flex max-h-[min(620px,80vh)] flex-col max-desk:h-(--sheet) max-desk:max-h-none">
      <div className="flex items-center gap-3 border-b border-rule px-4 py-3">
        <SearchIcon size={18} />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={LIST_ID}
          aria-activedescendant={rows.length > 0 ? optionId(activeIndex) : undefined}
          aria-label={t('Ticker, nom ou ISIN de la valeur')}
          placeholder={t('Ticker, nom ou ISIN : AIR, LVMH, Apple, DAX, DK0062498333…')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[22px] leading-8 font-bold tracking-wide text-ink uppercase placeholder:text-base placeholder:font-normal placeholder:tracking-normal placeholder:text-muted placeholder:normal-case focus:outline-none"
        />
        <kbd className="pointer-coarse:hidden rounded-control border border-rule px-1.5 text-2xs text-muted">{t('Échap')}</kbd>
      </div>
      <ul id={LIST_ID} role="listbox" aria-label={t('Valeurs')} className="min-h-0 flex-1 overflow-y-auto pb-2">
        {section(t('Mes positions'), held)}
        {section(t('Suivies'), watched)}
        {section(t('Autres valeurs'), others)}
      </ul>
      {/* The keys to choose with say nothing to a finger. */}
      <div className="border-t border-rule px-4 py-2 text-2xs text-muted pointer-coarse:has-[[data-keys]]:hidden">
        {error ? (
          <p role="alert" className="text-critical-ink">
            {error}
          </p>
        ) : searching ? (
          <p>{t('Recherche chez le courtier…')}</p>
        ) : answer && 'error' in answer ? (
          <p className="text-warning">{answer.error}</p>
        ) : rows.length === 0 ? (
          <p>{t('Aucune valeur pour « {query} ». Essaie le ticker exact, ou le nom de la société.', { query: query.trim() })}</p>
        ) : (
          <p data-keys>
            {mode === 'add'
              ? t("↑ ↓ pour choisir, Entrée pour l'ajouter à « {list} ».", { list: listName })
              : t('↑ ↓ pour choisir, Entrée pour ouvrir. Une valeur trouvée chez le courtier rejoint « {list} ».', { list: listName })}
          </p>
        )}
      </div>
    </div>
  );
}

type RowProps = {
  id: string;
  row: Row;
  active: boolean;
  current: boolean;
  account: Account | null;
  busy: boolean;
  // Choosing this row adds it to the list, rather than only opening it.
  adding: boolean;
  onHover: () => void;
  onChoose: () => void;
};

function ResultRow({ id, row, active, current, account, busy, adding, onHover, onChoose }: RowProps) {
  const item = row.kind === 'followed' ? row.instrument : row.match;
  const position = row.kind === 'followed' ? account?.positions.find((p) => p.symbol === item.symbol) : undefined;
  const pnl = position && account ? positionPnlLabel(position, position.marketPrice, account) : null;
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      onClick={onChoose}
      className={`touch group grid cursor-pointer content-center grid-cols-[4.5rem_minmax(0,1fr)_auto_auto] items-baseline gap-x-3 border-l-2 px-4 py-1.5 ${
        current ? 'border-set' : 'border-transparent'
      } ${active ? 'bg-raised' : ''}`}
    >
      <span className="font-bold text-ink">{item.symbol}</span>
      <span className="truncate text-ink-2">{item.name}</span>
      {/* A position held leaves its name no room for its exchange too, on a phone. */}
      <span className={`text-right text-2xs whitespace-nowrap text-muted ${position ? 'max-desk:invisible max-desk:w-0' : ''}`}>
        {item.exchange} {item.currency}
      </span>
      <span className="flex min-w-20 max-desk:min-w-0 items-baseline justify-end gap-2 text-2xs whitespace-nowrap tabular-nums">
        {busy && <span className="text-ink-2">{t('Ajout…')}</span>}
        {adding && !busy && <span className="text-set opacity-0 group-aria-selected:opacity-100 pointer-coarse:hidden">{t('Ajouter')}</span>}
        {position && (
          <>
            <span className="text-ink-2">{formatQty(position.qty, true)}</span>
            {pnl && <span className={pnl.gain ? 'text-good-ink' : 'text-critical-ink'}>{pnl.text}</span>}
          </>
        )}
      </span>
    </li>
  );
}
