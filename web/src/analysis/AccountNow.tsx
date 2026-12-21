import type { Account, ListingCurrency } from '../../../shared/schemas.ts';
import type { ReactNode } from 'react';
import { formatFixed, formatMoney, formatPct, signClass } from '../format.ts';
import { Money } from '../Money.tsx';
import { marginInterest, PACE_FROM_DAY } from './margin-interest.ts';
import { Block, dash, RATIO_DECIMALS } from './performance-pieces.tsx';
import { msg, t } from '../../../shared/i18n.ts';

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
  { below: 0.1, bar: 'bg-critical', word: msg('faible') },
  { below: 0.25, bar: 'bg-warning', word: msg('à surveiller') },
  { below: Infinity, bar: 'bg-good', word: msg('confortable') },
];

// What stands between the account and IBKR's forced liquidation: the amount, and the cushion as a gauge. The Simulation
// sells nothing of itself: the gauge says so.
function LiquidationMeter({ excess, cushion, currency, simulated }: { excess: number | undefined; cushion: number; currency: ListingCurrency; simulated: boolean }) {
  const known = Number.isFinite(cushion);
  const share = known ? Math.min(1, Math.max(0, cushion)) : 0;
  const look = CUSHION_LOOK.find((l) => share < l.below)!;
  const said = known ? t('Réserve de marge {pct}, {word}', { pct: formatPct(cushion * 100, 0), word: t(look.word) }) : t('Réserve de marge inconnue');
  return (
    <div className="grid content-start gap-1.5">
      <span className="text-2xs text-muted">{t('Avant liquidation')}</span>
      <span className="text-figure font-bold tabular-nums text-ink">{excess === undefined || !Number.isFinite(excess) ? dash : <Money value={excess} currency={currency} />}</span>
      <div
        role="meter"
        aria-label={t('Réserve de marge')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
        className="h-2 overflow-hidden rounded-full bg-raised"
      >
        <span className={`block h-full rounded-full ${look.bar}`} style={{ width: `${share * 100}%` }} />
      </div>
      <span className="text-2xs text-ink-2">
        {simulated ? t('{cushion} : à zéro, la Simulation refuse les ordres qui ajoutent du risque, sans rien vendre d’elle-même.', { cushion: said }) : t('{cushion} : à zéro, IBKR vend des positions de lui-même.', { cushion: said })}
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
        label: t('dont {currency}', { currency: c.currency }),
        value: <Money value={c.amount} currency={c.currency} />,
        ...(c.amount < 0
          ? { note: Number.isFinite(c.base) && c.currency !== currency ? t('Emprunté sur marge, avec intérêts : {base}', { base: formatMoney(c.base, currency) }) : t('Emprunté sur marge, avec intérêts') }
          : c.currency !== currency && Number.isFinite(c.base)
            ? { note: t('Soit {base}', { base: formatMoney(c.base, currency) }) }
            : {}),
      }))
    : [];
  return (
    <Block id="account-now" title={t('Ton compte aujourd’hui')} lead={account.simulated ? t('Les chiffres de la Simulation en direct, quelle que soit la période choisie plus bas. Sa marge est celle d’IBKR sur les actions (Reg T) : la moitié d’une position pour l’ouvrir, un quart d’un achat et 30 % d’une vente à découvert pour la garder. Sans intérêts ni frais d’emprunt de titres, sans le levier ×4 du day trading, et sans liquidation forcée : passé la marge de maintenance, elle refuse tout ordre qui ajoute du risque.') : t('Les chiffres d’IBKR en direct, quelle que soit la période choisie plus bas.')}>
      <div className="grid gap-6 desk:grid-cols-2">
        <div className="grid content-start gap-0.5">
          <span className="text-2xs text-muted">{t('Valeur nette de liquidation')}</span>
          <span className="text-4xl font-bold tabular-nums text-ink">{money(nav)}</span>
          <span className="text-2xs text-ink-2">{t('Le compte tout vendu, cash compris')}</span>
        </div>
        <LiquidationMeter excess={balances?.excessLiquidity} cushion={account.marginCushion} currency={currency} simulated={account.simulated === true} />
      </div>
      <div className="grid gap-6 desk:grid-cols-2">
        <Ledger
          title={t('Avoirs')}
          rows={[
            split
              ? { label: t('Cash'), value: money(cash), note: t('Toutes devises, en {currency}', { currency }) }
              : { label: t('Cash'), value: money(cash), ...(known(cash) && cash < 0 && { note: t('Négatif : emprunté sur marge, avec intérêts') }) },
            ...cashRows,
            // Leverage starts past the capital: under it, the figure is the share of the capital invested, the rest is cash.
            { label: t('Valeur des positions'), value: money(gross), ...(Number.isFinite(leverage) && { note: leverage >= 1 ? t('Levier {x}×', { x: formatFixed(leverage, RATIO_DECIMALS) }) : t('{pct} du capital investi', { pct: formatPct(leverage * 100, 0) }) }) },
            ...(interest
              ? [
                  interest.perMonth !== null
                    ? {
                        label: t('Intérêts de l’emprunt'),
                        value: (
                          <>
                            <Money value={interest.perMonth} currency={currency} /> {t('par mois')}
                          </>
                        ),
                        note: t('Au rythme d’IBKR : {amount} courus depuis le 1er du mois', { amount: formatMoney(interest.accrued, currency) }),
                      }
                    : { label: t('Intérêts de l’emprunt'), value: money(interest.accrued), note: t('Courus, pas encore prélevés (le mois écoulé l’est vers son 3e jour ouvré) ; le coût mensuel s’estime à partir du {day}', { day: PACE_FROM_DAY }) },
                ]
              : []),
            { label: t('P&L latent'), value: signed(balances?.unrealizedPnl), tone: known(balances?.unrealizedPnl) ? signClass(balances.unrealizedPnl) : undefined },
            ...(dayRealized !== undefined
              ? [{ label: t('Réalisé du jour'), value: signed(dayRealized), note: t('Achats et ventes du jour rapprochés entre eux, frais déduits'), tone: signClass(dayRealized) }]
              : []),
            {
              label: account.simulated ? t('Réalisé') : t('Réalisé IBKR'),
              value: signed(balances?.realizedPnl),
              note: t('Ventes valorisées au coût moyen de la position'),
              tone: known(balances?.realizedPnl) ? signClass(balances.realizedPnl) : undefined,
            },
          ]}
        />
        <Ledger
          title={t('Marge')}
          rows={[
            { label: t('Fonds disponibles'), value: money(balances?.availableFunds), note: t('Libres pour un nouvel ordre') },
            { label: t('Pouvoir d’achat'), value: money(balances?.buyingPower), note: t('Ce que la marge permet d’acheter') },
            { label: t('Marge initiale'), value: money(balances?.initMargin) },
            { label: t('Marge de maintenance'), value: money(balances?.maintMargin), note: t('Le minimum à garder') },
          ]}
        />
      </div>
    </Block>
  );
}

