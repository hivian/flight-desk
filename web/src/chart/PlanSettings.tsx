import { useEffect, useRef } from 'react';
import { distancePct, sizePlan, type Plan, type Sizing, type TickRule } from '../../../shared/risk.ts';
import type { ListingCurrency, Side } from '../../../shared/schemas.ts';
import { formatPct } from '../format.ts';
import { LEVELS_TOP_DOWN } from '../plan-levels.ts';
import { PriceField } from '../ticket/PriceField.tsx';
import { sideOptions, SizeSection } from '../ticket/TicketSections.tsx';
import { Dialog, Segmented } from '../ui.tsx';
import { PLAN_FIGURES, type PlanFigure, type PlanInfo } from './chart-prefs.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

const FIGURE_LABEL: Record<PlanFigure, string> = translated({
  prices: msg('Prix'),
  amounts: msg('Gain et perte prévus'),
  r: 'R',
  percent: msg('% depuis l’entrée'),
  atr: msg('Écart en ATR'),
  adr: msg('Écart en ADR'),
  shares: msg('Nombre d’actions'),
});

type Props = {
  open: boolean;
  plan: Plan | null;
  sizing: Sizing | null;
  tickOf: TickRule;
  currency: ListingCurrency;
  // An order sending: the plan is shown, not changed.
  locked: boolean;
  onPlanChange: (plan: Plan) => void;
  onSideChange: (side: Side) => void;
  onRiskPctChange: (riskPct: number) => void;
  onSharesChange: (shares: number) => void;
  // The figures written on its box, each shown or not.
  info: PlanInfo;
  onInfoChange: (info: PlanInfo) => void;
  onClose: () => void;
};

// The trade tool's settings, opened by a double click on it as on TradingView: its side, entry, stop and target, and the
// risk or the number of shares that sizes it. Each change shows at once on the chart and in the ticket; cancelling, by
// its button, Escape or a click beside, puts back the plan and the size it opened on.
export function PlanSettings({ open, plan, sizing, tickOf, currency, locked, onPlanChange, onSideChange, onRiskPctChange, onSharesChange, info, onInfoChange, onClose }: Props) {
  const opened = useRef<{ plan: Plan; sizing: Sizing; info: PlanInfo } | null>(null);
  useEffect(() => {
    opened.current = open && plan && sizing ? { plan, sizing, info } : null;
    // Taken once, when it opens: the changes made in it are not what cancelling goes back to.
  }, [open]);
  const cancel = () => {
    if (opened.current && !locked) {
      onPlanChange(opened.current.plan);
      const { riskPct, shares } = opened.current.sizing;
      onRiskPctChange(riskPct);
      if (shares !== undefined) onSharesChange(shares);
    }
    if (opened.current) onInfoChange(opened.current.info);
    onClose();
  };
  return (
    <Dialog open={open && plan !== null && sizing !== null} label={t('Plan de trade')} onClose={cancel} movable className="mt-[8vh] w-[min(420px,calc(100vw-32px))]">
      {plan && sizing && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onClose();
          }}
          className="grid gap-4 p-4"
        >
          <h2 className="font-bold">{t('Plan de trade')}</h2>
          <fieldset disabled={locked} className="grid gap-3">
            <Segmented label={t('Sens')} options={sideOptions()} value={plan.side} onChange={onSideChange} />
            <div className="grid gap-1.5">
              {LEVELS_TOP_DOWN[plan.side].map((level) => (
                <PriceField
                  key={level}
                  level={level}
                  value={plan[level]}
                  tickOf={tickOf}
                  hint={level !== 'entry' ? formatPct(distancePct(plan, level), 1, true) : ''}
                  onCommit={(value) => onPlanChange({ ...plan, [level]: value })}
                />
              ))}
            </div>
            {/* The ticket's own section, its margins and its rule beneath taken back to the dialog's. */}
            <div className="-mx-4 -mb-4">
              <SizeSection sizing={sizing} exposure={sizePlan(plan, sizing)} currency={currency} onRiskPctChange={onRiskPctChange} onSharesChange={onSharesChange} />
            </div>
          </fieldset>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 font-bold">{t('Infos sur le graphique')}</legend>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
              {PLAN_FIGURES.map((figure) => (
                <label key={figure} className="flex items-center gap-2 text-ink-2">
                  <input
                    type="checkbox"
                    checked={info[figure]}
                    onChange={(event) => onInfoChange({ ...info, [figure]: event.target.checked })}
                    className="accent-[var(--color-set)]"
                  />
                  {FIGURE_LABEL[figure]}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={cancel} className="btn btn-secondary">
              {t('Annuler')}
            </button>
            <button type="submit" className="btn btn-primary">
              {t('Valider')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
