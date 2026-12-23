import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { LIMIT_COPY, ORDER_TYPE_COPY, SIDE_COPY, TIF_COPY, TRAILING_STOP } from '../../../shared/copy.ts';
import { distancePct, RISK_BAR, RISK_PRESETS, unsized, type Exposure, type Plan, type Sizing, type TickRule, roundToTick } from '../../../shared/risk.ts';
import { FLOOR_LIMITS, Side, type OrderType, type CheckState, type ListingCurrency, type TradingMode, Tif, TrailUnit, type Trail } from '../../../shared/schemas.ts';
import { formatCount, formatPct, LIMIT_FORMAT, orUnknown, parseDecimal, trailText } from '../format.ts';
import { LEVELS_TOP_DOWN } from '../plan-levels.ts';
import { Section, Segmented, WarningIcon } from '../ui.tsx';
import { useRules } from '../use-rules.ts';
import { MAX_TAGS, TAG_NAME_MAX } from '../../../shared/journal-tags.ts';
import { useJournalTags } from '../limits/journal-tags.ts';
import { usePhone } from '../shell/use-phone.ts';
import { ExposureLines, type LocalCurrency } from './ExposureLines.tsx';
import { PriceField } from './PriceField.tsx';
import { SlideToSend } from './SlideToSend.tsx';
import type { Readiness } from './readiness.ts';
import type { OrderSubmission } from './use-order-submission.ts';
import { useReadThrough } from './use-read-through.ts';
import { msg, t } from '../../../shared/i18n.ts';

// Read when the ticket draws, in the desk's language.
export const sideOptions = () => Side.options.map((side) => ({ value: side, label: SIDE_COPY[side].label }));
// Market first, as in the order alone: one order of the types whatever the mode.
const orderTypeOptions = () => (['MKT', 'STP', 'LMT'] as const satisfies readonly OrderType[]).map((type) => ({ value: type, label: ORDER_TYPE_COPY[type].label, title: ORDER_TYPE_COPY[type].title }));
const primaryButton = 'btn btn-primary w-full py-3';
// The ticket's foot, the send button on it: over a phone's home indicator.
export const SEND_FOOT = 'sticky [@media(max-height:520px)]:static bottom-0 mt-auto border-t border-rule bg-panel px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom,0px))]';

// The order in a few words, on the send button and atop its summary: « Acheter 40 AIR », « Acheter AIR » not sized yet.
export const orderHeadline = (side: Side, qty: number | null, symbol: string) => `${SIDE_COPY[side].verb} ${qty === null ? '' : `${formatCount(qty)} `}${symbol}`;

export function PlanSection(props: {
  plan: Plan;
  orderType: OrderType;
  tickOf: TickRule;
  onSideChange: (side: Side) => void;
  onOrderTypeChange: (type: OrderType) => void;
  onPlanChange: (plan: Plan) => void;
  // Eligible outside regular hours: the limit entry and the legs; a market entry never, so the box goes with it.
  outsideRth?: boolean;
  onOutsideRthChange?: (outsideRth: boolean) => void;
  // The entry's time in force; a market entry goes for the day, so the choice goes with it.
  tif: Tif;
  onTifChange: (tif: Tif) => void;
  // The stop trailing, by an amount or a percent; null, a plain stop.
  trailUnit: TrailUnit | null;
  onTrailUnitChange: (unit: TrailUnit | null) => void;
}) {
  const { plan, orderType, tickOf } = props;
  const phone = usePhone();
  const trail = props.trailUnit && trailFrom(plan.entry, plan.stop, props.trailUnit, tickOf);
  const options = (
    <>
      {orderType !== 'MKT' && <TifChoice value={props.tif} onChange={props.onTifChange} />}
      {props.onOutsideRthChange && <OutsideRthBox checked={props.outsideRth ?? false} market={orderType !== 'LMT'} onChange={props.onOutsideRthChange} />}
      <TrailBox unit={props.trailUnit} trail={trail} tickOf={tickOf} onChange={props.onTrailUnitChange} />
    </>
  );
  // What the folded options hold, said without opening them.
  const chosen = [orderType !== 'MKT' && TIF_COPY[props.tif].label, props.outsideRth && orderType === 'LMT' && t('Hors séance'), props.trailUnit && t(TRAILING_STOP)].filter(Boolean).join(' · ');
  const choices = (
    <div className="grid gap-2">
      <Segmented label={t('Sens')} options={sideOptions()} value={plan.side} onChange={props.onSideChange} />
      <Segmented label={t("Type d'ordre")} options={orderTypeOptions()} value={orderType} onChange={props.onOrderTypeChange} size="sm" />
      {!phone && options}
    </div>
  );
  return (
    <Section title={phone ? null : t('Plan')}>
      {/* On a phone the prices come first, under the chart they are read on: the side was picked by its button. */}
      {!phone && choices}
      <div className="grid gap-1.5 not-first:mt-3 max-desk:mb-3">
        {LEVELS_TOP_DOWN[plan.side].map((level) => (
          <PriceField
            key={level}
            level={level}
            value={plan[level]}
            tickOf={tickOf}
            hint={level !== 'entry' ? formatPct(distancePct(plan, level), 1, true) : orderType === 'MKT' ? t('estimée') : ''}
            onCommit={(value) => props.onPlanChange({ ...plan, [level]: value })}
          />
        ))}
      </div>
      {phone && choices}
      {/* What is changed less often folds under them. */}
      {phone && (
        <details className="mt-2">
          <summary className="touch flex cursor-pointer items-center gap-2 text-ink-2 [&::-webkit-details-marker]:hidden">
            <span aria-hidden="true" className="inline-block [[open]>summary>&]:rotate-90">›</span>
            {t('Options')}
            <span className="ml-auto text-2xs text-muted">{chosen}</span>
          </summary>
          <div className="grid gap-2 pb-1">{options}</div>
        </details>
      )}
    </Section>
  );
}

// How long an entry works: for the day, or until it fills or is cancelled.
export function TifChoice({ value, onChange }: { value: Tif; onChange: (tif: Tif) => void }) {
  return <Segmented label={t('Validité')} options={Tif.options.map((tif) => ({ value: tif, label: TIF_COPY[tif].label, title: TIF_COPY[tif].title }))} value={value} onChange={onChange} size="sm" />;
}

// A stop's distance from the price it starts from, as it will trail: in price on the tick, or in % to the hundredth.
export function trailFrom(price: number, stop: number, unit: TrailUnit, tickOf: TickRule): Trail {
  const distance = Math.abs(price - stop);
  return unit === 'amount' ? { unit, value: roundToTick(distance, tickOf(stop)) } : { unit, value: Math.round((distance / price) * 10_000) / 100 };
}

const trailUnitOptions = () => [
  { value: TrailUnit.enum.amount, label: t('Écart en prix') },
  { value: TrailUnit.enum.percent, label: t('Écart en %') },
];

// The stop as a trailing stop: from its price, it follows the market at its distance now, by an amount or a percent,
// and never goes back. `trail`: that distance, said beside; null while it cannot be measured.
export function TrailBox({ unit, trail, tickOf, onChange }: { unit: TrailUnit | null; trail: Trail | null; tickOf: TickRule; onChange: (unit: TrailUnit | null) => void }) {
  return (
    <div className="grid gap-1.5">
      <label className="flex items-center gap-2 text-2xs text-ink-2" title={t('Le stop part de son prix, où le risque est mesuré, puis suit le cours à cette distance quand il va dans ton sens, sans jamais reculer.')}>
        <input type="checkbox" checked={unit !== null} onChange={(event) => onChange(event.target.checked ? 'amount' : null)} className="accent-[var(--color-set)]" />
        {t(TRAILING_STOP)}
        {trail && <span className="tabular-nums text-muted">{t('à {distance} du cours', { distance: trailText(trail, tickOf) })}</span>}
      </label>
      {unit !== null && <Segmented label={t('Distance du stop suiveur')} options={trailUnitOptions()} value={unit} onChange={onChange} size="sm" />}
    </div>
  );
}

type SizeProps = {
  sizing: Sizing;
  exposure: Exposure | null;
  currency: ListingCurrency;
  local?: LocalCurrency;
  onRiskPctChange: (riskPct: number) => void;
  onSharesChange: (shares: number) => void;
};

// Sized by a risk preset, or by the number of shares typed over the one it gives; a preset sizes by the risk again.
// « Hors séance » : the order eligible in the pre-market and after the close at IBKR. A market order never is: the
// box is disabled with it, and says why.
export function OutsideRthBox({ checked, market, onChange }: { checked: boolean; market: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-2xs text-ink-2" title={market ? t('Seuls un ordre limite et un stop limite s’exécutent hors séance.') : t('Exécutable aussi la nuit, en pré-marché et après la clôture, aux heures étendues d’IBKR (21 h – 20 h New York) : la limite et l’objectif ; un stop simple reste en séance.')}>
      <input type="checkbox" checked={checked && !market} disabled={market} onChange={(event) => onChange(event.target.checked)} className="accent-[var(--color-set)]" />
      {t('Hors séance')}
    </label>
  );
}

const { max: MOST_RISK, warned: WARNED_RISK, fine: FINE, coarse: COARSE } = RISK_BAR;
// The bar's scale, in hundredths of its length: its first half holds what a trade usually risks, evenly; past it the risk
// climbs ever faster, from the first half's own pace where they meet to the whole capital at the end. CLIMB is what makes
// it end there: (e^CLIMB - 1) / CLIMB = (MOST_RISK - WARNED_RISK) / WARNED_RISK.
const CLIMB = 5.62216;
const placeOf = (risk: number) => (risk <= WARNED_RISK ? (risk / WARNED_RISK) * 50 : 50 + (Math.log1p(((risk - WARNED_RISK) * CLIMB) / WARNED_RISK) / CLIMB) * 50);
const riskAt = (place: number) => (place <= 50 ? (place / 50) * WARNED_RISK : WARNED_RISK + (Math.expm1(((place - 50) / 50) * CLIMB) * WARNED_RISK) / CLIMB);
const toNotch = (risk: number) => {
  const notch = risk <= WARNED_RISK ? FINE : COARSE;
  return Math.round(risk / notch) * notch;
};
// The next notch up, or down, from a risk that may stand between two.
const nextNotch = (risk: number, way: 1 | -1) => {
  const notch = risk < WARNED_RISK || (risk === WARNED_RISK && way < 0) ? FINE : COARSE;
  return Math.min(MOST_RISK, Math.max(0, (way > 0 ? Math.floor(risk / notch) + 1 : Math.ceil(risk / notch) - 1) * notch));
};
const ARROWS: Record<string, 1 | -1> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };

// Sized by the risk, a preset or a notch of the bar, or by the number of shares typed: the bar then stands at the risk they
// make, between two notches if need be.
export function SizeSection({ sizing, exposure, currency, local, onRiskPctChange, onSharesChange }: SizeProps) {
  const byShares = sizing.shares !== undefined;
  const risk = byShares ? (exposure?.riskPct ?? 0) : sizing.riskPct;
  // Where the thumb is held: it follows the hand while the risk goes by notches, and settles on one once let go. Moved by
  // the page in the middle of a drag, the browser would let it go.
  const [held, setHeld] = useState<number | null>(null);
  const place = held ?? placeOf(risk);
  return (
    <Section title={t('Taille')} aside={<span className="text-2xs text-muted">{t('risque en % du capital')}</span>}>
      <Segmented
        label={t('Risque')}
        options={RISK_PRESETS.map((value) => ({ value, label: formatPct(value, 2) }))}
        value={byShares ? null : sizing.riskPct}
        onChange={onRiskPctChange}
        size="sm"
      />
      <div className="mt-2 grid grid-cols-[1fr_6ch] items-center gap-x-2.5">
        <input
          type="range"
          aria-label={t('Risque')}
          aria-valuetext={formatPct(risk, 2)}
          min={0}
          max={100}
          step="any"
          value={place}
          style={{ '--at': place } as CSSProperties}
          onPointerDown={() => {
            setHeld(place);
            // Wherever it is let go, out of the bar too.
            window.addEventListener('pointerup', () => setHeld(null), { once: true });
          }}
          onPointerCancel={() => setHeld(null)}
          onChange={(event) => {
            const at = event.target.valueAsNumber;
            if (held !== null) setHeld(at);
            onRiskPctChange(toNotch(riskAt(at)));
          }}
          onKeyDown={(event) => {
            const way = ARROWS[event.key];
            if (way === undefined) return;
            event.preventDefault();
            onRiskPctChange(nextNotch(risk, way));
          }}
          className="risk-bar touch min-w-0 touch-pan-y"
        />
        <output className="font-bold whitespace-nowrap tabular-nums">{formatPct(risk, 2)}</output>
        <div aria-hidden className="grid grid-cols-3 text-2xs text-muted">
          <span>{formatPct(0, 0)}</span>
          <span className="text-center">{formatPct(WARNED_RISK, 0)}</span>
          <span className="text-right">{formatPct(MOST_RISK, 0)}</span>
        </div>
      </div>
      {risk > WARNED_RISK && (
        <p className="mt-2 flex items-center gap-1.5 text-2xs text-warning">
          <WarningIcon /> {t('Plus de {pct} du capital risqué sur un seul trade.', { pct: formatPct(WARNED_RISK, 0) })}
        </p>
      )}
      {exposure && (
        <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
          <dt className="sr-only">{t('Quantité')}</dt>
          <dd className="col-span-2 flex items-baseline gap-2 text-figure font-bold">
            <SharesField shares={unsized(sizing) ? null : exposure.qty} onType={onSharesChange} /> {t('actions')}
          </dd>
          {!unsized(sizing) && <ExposureLines exposure={exposure} currency={currency} local={local} />}
        </dl>
      )}
    </Section>
  );
}

// The quantity, typed over, each whole number of shares taken as it is typed; anything else, the last one is back on leaving.
function SharesField({ shares, onType }: { shares: number | null; onType: (shares: number) => void }) {
  // What is being typed, for the shares it stands for: sized another way meanwhile, the field shows the new ones.
  const [draft, setDraft] = useState<{ text: string; shares: number | null } | null>(null);
  return (
    <input
      aria-label={t('Quantité')}
      inputMode="numeric"
      value={draft && draft.shares === shares ? draft.text : shares === null ? '' : formatCount(shares)}
      onChange={(event) => {
        const text = event.target.value;
        const typed = parseDecimal(text);
        const whole = typed !== null && Number.isInteger(typed);
        setDraft({ text, shares: whole ? typed : shares });
        if (whole) onType(typed);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.preventDefault();
        if (event.key === 'Enter' || event.key === 'Escape') setDraft(null);
      }}
      className="field w-28 px-2 py-0.5 text-right tabular-nums"
    />
  );
}

// The adopted rules, under the trade they bear on: what the trader promised to keep.
// The trade's setup, from the trader's list (Rules): one tap, a second one takes it back, never asked for. « + » names a new
// one, kept in that list and picked at once; a name the list holds already picks that one, taken back if it was retired.
export function SetupChoice({ value, onChange }: { value: string | null; onChange: (setup: string | null) => void }) {
  const [{ setups }, setTags] = useJournalTags();
  const [name, setName] = useState<string | null>(null);
  const offered = setups.filter((setup) => !setup.retired);
  const add = () => {
    const added = name?.trim();
    setName(null);
    if (!added) return;
    const known = setups.find((setup) => setup.name.toLowerCase() === added.toLowerCase());
    const id = known?.id ?? crypto.randomUUID();
    setTags((tags) => ({ ...tags, setups: known ? tags.setups.map((setup) => (setup.id === id ? { ...setup, retired: false } : setup)) : [...tags.setups, { id, name: added, retired: false }] }));
    onChange(id);
  };
  return (
    <div role="group" aria-label={t('Setup')} className="flex flex-wrap items-center gap-1.5 border-b border-rule px-4 py-2.5 text-2xs">
      <span className="mr-1 text-muted">{t('Setup')}</span>
      {offered.map((setup) => (
        <button
          key={setup.id}
          type="button"
          aria-pressed={value === setup.id}
          onClick={() => onChange(value === setup.id ? null : setup.id)}
          className={`touch rounded-control border px-2 py-0.5 ${value === setup.id ? 'border-transparent bg-selected text-on-selected' : 'border-rule text-ink-2 hover:text-ink'}`}
        >
          {setup.name}
        </button>
      ))}
      {name !== null ? (
        <>
          <input
            aria-label={t('Nouveau setup')}
            autoFocus
            value={name}
            maxLength={TAG_NAME_MAX}
            placeholder={t('Gap d’ouverture')}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => !name.trim() && setName(null)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== 'Escape') return;
              event.preventDefault();
              if (event.key === 'Enter') add();
              else setName(null);
            }}
            className="field w-36 px-2 py-0.5 text-2xs"
          />
          <button type="button" disabled={!name.trim()} onClick={add} className="btn btn-primary btn-sm">
            {t('Ajouter')}
          </button>
        </>
      ) : (
        setups.length < MAX_TAGS && (
          <button type="button" aria-label={t('Nouveau setup')} title={t('Nouveau setup')} onClick={() => setName('')} className="touch rounded-control border border-dashed border-edge px-2 py-0.5 text-ink-2 hover:text-ink">
            +
          </button>
        )
      )}
    </div>
  );
}

export function RulesReminder() {
  const { rules } = useRules();
  const adopted = rules?.filter((rule) => rule.status === 'adopted') ?? [];
  if (adopted.length === 0) return null;
  return (
    <div className="mx-4 my-3 grid gap-1 border-l-2 border-set pl-3">
      <span className="text-2xs text-muted">{t('Tes règles')}</span>
      <ul className="grid gap-0.5 text-2xs text-ink-2">
        {adopted.map((rule) => (
          <li key={rule.id}>{rule.text}</li>
        ))}
      </ul>
    </div>
  );
}

const STATE_LOOK: Record<CheckState, { word: string; className: string; path: string }> = {
  ok: { word: msg('respectée'), className: 'text-good-ink', path: 'M3 8.5l3 3 7-7' },
  near: { word: msg('proche'), className: 'text-warning', path: 'M8 3v6M8 12.5v.5' },
  breached: { word: msg('enfreinte'), className: 'text-critical-ink', path: 'M4 4l8 8M12 4l-8 8' },
};

function StateMark({ state }: { state: CheckState }) {
  const look = STATE_LOOK[state];
  return (
    <span className={`inline-flex items-center gap-1.5 ${look.className}`}>
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path d={look.path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      {t(look.word)}
    </span>
  );
}

// Warnings only: a limit past is said and written with the order, it holds nothing (the day's lock, on, is a blocker). `cautions`: what the trader's own
// record says against this order now (a loss just closed on the stock, an hour where it trails), said the same way.
export function LimitsSection({ readiness, cautions = [] }: { readiness: Readiness; cautions?: string[] }) {
  const { checks, breached } = readiness;
  if (checks.length === 0 && cautions.length === 0) return null;
  return (
    <Section title={t('Limites')} aside={<span className="text-2xs text-muted">{t('après cet ordre')}</span>}>
      {cautions.map((caution) => (
        <p key={caution} className="mb-2 text-2xs text-warning">
          {caution}
        </p>
      ))}
      <ul className="grid gap-1.5">
        {checks.map((check) => (
          <li key={check.kind} className="grid grid-cols-[1fr_auto_76px] items-baseline gap-3 max-desk:grid-cols-[1fr_auto_6rem] max-desk:gap-2">
            <span className="text-ink-2">{LIMIT_COPY[check.kind]}</span>
            <span className="text-right tabular-nums">
              {orUnknown(check.measured, LIMIT_FORMAT[check.kind])}
              <span className="text-muted">
                {FLOOR_LIMITS.has(check.kind) ? ' / min ' : ' / '}
                {LIMIT_FORMAT[check.kind](check.limit)}
              </span>
            </span>
            <span className="text-2xs">
              <StateMark state={check.state} />
            </span>
          </li>
        ))}
      </ul>
      {breached.length > 0 && readiness.blocker === null && (
        <p className="mt-3 text-2xs text-warning">
          {breached.length > 1
            ? t("Avertissement : ces dépassements seront notés avec l'ordre, rien ne bloque l'envoi.")
            : t("Avertissement : ce dépassement sera noté avec l'ordre, rien ne bloque l'envoi.")}
        </p>
      )}
    </Section>
  );
}

type SendBarProps = {
  blocker: string | null;
  // The line over the button once nothing blocks: what sending accepts.
  ready: ReactNode;
  // The button's words: the order in a few.
  label: string;
  mode: TradingMode;
  submission: OrderSubmission;
  onReview: () => void;
  // The button sends at once, without a summary to confirm: on a phone, slid rather than tapped.
  slide?: boolean;
};

// The send button and the line above it: what sending accepts, what the last send became.
export function SendBar({ blocker, ready, label, mode, submission, onReview, slide = false }: SendBarProps) {
  const { status } = submission;
  // On a phone the button stays under the thumb while the rest of the order is below: nothing leaves before it was seen.
  const line = useRef<HTMLParagraphElement>(null);
  const read = useReadThrough(line, usePhone());
  const waiting = read ? null : t('Fais défiler jusqu’en bas');
  const disabled = blocker !== null || submission.busy || !read;
  // An order of unknown fate prepared on the other account: the engine would refuse it here.
  const otherAccount = status.kind === 'unknown' && status.request.mode !== mode ? (status.request.mode === 'live' ? t('réel') : t('démo')) : null;
  const statusLine = (() => {
    switch (status.kind) {
      case 'sending':
        return <span className="text-ink-2">{t('Envoi en cours…')}</span>;
      case 'sent':
        return (
          <>
            <span className="text-good-ink">{status.message}</span>
            {status.warning && <span className="block text-warning">{status.warning}</span>}
          </>
        );
      case 'rejected':
        return <span className="text-critical-ink">{status.message}</span>;
      case 'unknown':
        return otherAccount ? (
          <span className="text-warning">
            {status.message}{' '}
            {t("Cet ordre a été préparé sur le compte {account} : il ne repart pas sur celui-ci. Repasse sur le compte {account} pour le renvoyer, ou abandonne-le si tu as vérifié chez le courtier qu'il n'est pas parti.", { account: otherAccount })}
          </span>
        ) : (
          <span className="text-warning">
            {status.message} {t("Renvoyer le même ordre ne créera pas de doublon. Si tu as vérifié chez le courtier qu'il n'est pas parti, tu peux abandonner cet envoi.")}
          </span>
        );
      default:
        if (!blocker) return <span className="text-ink">{ready}</span>;
        // What holds the order, in the warning's colour with its sign: not a footnote.
        return (
          <span className="inline-flex items-start gap-1.5 text-warning">
            <span className="mt-0.5 shrink-0">
              <WarningIcon />
            </span>
            {blocker}
          </span>
        );
    }
  })();

  return (
    <>
      <p ref={line} className="mb-2.5 min-h-9 text-2xs" role="status">
        {statusLine}
      </p>
      {status.kind === 'unknown' ? (
        <div className="grid gap-2">
          <button type="button" disabled={otherAccount !== null} onClick={submission.resend} className={primaryButton}>
            {t('Renvoyer le même ordre')}
          </button>
          <button type="button" onClick={submission.abandon} className="btn btn-secondary w-full py-2">
            {t('Abandonner cet envoi')}
          </button>
        </div>
      ) : slide ? (
        <SlideToSend label={label} waiting={waiting} disabled={disabled} danger={mode === 'live'} onSend={onReview} />
      ) : (
        <button type="button" disabled={disabled} onClick={onReview} className={primaryButton}>
          <span>
            {label}
            {waiting && <span className="block text-2xs font-normal">{waiting}</span>}
          </span>
        </button>
      )}
    </>
  );
}
