import type { Exposure } from '../../../shared/risk.ts';
import type { ListingCurrency } from '../../../shared/schemas.ts';
import type { ReactNode } from 'react';
import { formatMoney, formatPct, formatR } from '../format.ts';
import { Money } from '../Money.tsx';
import { t } from '../../../shared/i18n.ts';

// One figure of an order: its label, its value and what it means against the plan or the capital.
export function Line({ label, value, hint, strong, warn }: { label: string; value: ReactNode; hint: string; strong?: boolean; warn?: boolean }) {
  return (
    <>
      <dt className="text-ink-2">{label}</dt>
      <dd className={`text-right tabular-nums ${strong ? 'font-bold text-ink' : 'text-ink'}`}>
        {value} <span className={`font-normal ${warn ? 'text-warning' : 'text-muted'}`}>{hint}</span>
      </dd>
    </>
  );
}

// Past the whole capital, a position is bought on margin: said whatever the limits are set to.
const ON_MARGIN_PCT = 100;

// The stock's own currency and its rate to the account's: a position in dollars or Hong Kong dollars is also said in them.
export type LocalCurrency = { currency: ListingCurrency; fxToBase: number };

// What a position is worth, in the account's currency, the stock's own beside it when it is another, and its share of
// the capital.
export function PositionSize({ notional, pct, currency, local }: { notional: number; pct: number; currency: ListingCurrency; local?: LocalCurrency }) {
  // A London stock in pence on an account in pounds is in the account's money already.
  const apart = local && local.currency !== currency && !(local.currency === 'GBX' && currency === 'GBP');
  const own = apart && local.fxToBase > 0 ? `${formatMoney(notional / local.fxToBase, local.currency)}, ` : '';
  return (
    <Line
      label={t('Taille de la position')}
      value={<Money value={notional} currency={currency} />}
      hint={pct > ON_MARGIN_PCT ? t('({own}{pct} du capital, sur marge)', { own, pct: formatPct(pct, 0) }) : t('({own}{pct} du capital)', { own, pct: formatPct(pct, 0) })}
      warn={pct > ON_MARGIN_PCT}
    />
  );
}

// What an order commits, as the ticket and its summary write it alike: the loss at the stop, the gain at the target,
// the amount engaged.
export function ExposureLines({ exposure, currency, local, strongLoss = false }: { exposure: Exposure; currency: ListingCurrency; local?: LocalCurrency; strongLoss?: boolean }) {
  const money = (value: number) => <Money value={value} currency={currency} />;
  return (
    <>
      <Line label={t('Risque au stop')} value={money(exposure.riskAmount)} hint={t('({pct} du capital)', { pct: formatPct(exposure.riskPct, 2) })} strong={strongLoss} />
      <Line label={t("Gain à l'objectif")} value={money(exposure.rewardAmount)} hint={`(${formatR(exposure.rewardR)})`} />
      <PositionSize notional={exposure.notional} pct={exposure.notionalPct} currency={currency} local={local} />
    </>
  );
}
