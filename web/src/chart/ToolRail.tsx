import { useId, useRef, useState, type ReactNode, type ToggleEvent } from 'react';
import type { DrawingTool, Side } from '../../../shared/schemas.ts';
import { CANDLE_STYLES, type CandleStyle, type DrawingPrefs, type MagnetMode, type PriceScale } from './chart-prefs.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

type Tool = { name: DrawingTool; label: string; icon: ReactNode };
type Group = { id: string; label: string; tools: Tool[] };

const dot = (x: number, y: number) => <circle cx={x} cy={y} r="1.6" fill="currentColor" stroke="none" />;

// TradingView's left bar: one button per family, showing the tool used last; the arrow beside it lists the others.
const TOOL_GROUPS: Group[] = translated([
  {
    id: 'lines',
    label: msg('Lignes'),
    tools: [
      { name: 'segment', label: msg('Ligne de tendance'), icon: <><path d="M4 14L14 4" />{dot(4, 14)}{dot(14, 4)}</> },
      { name: 'rayLine', label: msg('Demi-droite'), icon: <><path d="M4 14L17 1" />{dot(4, 14)}{dot(11, 7)}</> },
      { name: 'straightLine', label: msg('Droite étendue'), icon: <><path d="M1 17L17 1" />{dot(6, 12)}{dot(12, 6)}</> },
      { name: 'arrow', label: msg('Flèche'), icon: <path d="M3 15L14 4M14 4H8.5M14 4v5.5" /> },
      { name: 'horizontalStraightLine', label: msg('Ligne horizontale'), icon: <><path d="M1 9h16" />{dot(9, 9)}</> },
      { name: 'horizontalRayLine', label: msg('Demi-droite horizontale'), icon: <><path d="M4 9h13" />{dot(4, 9)}</> },
      { name: 'horizontalSegment', label: msg('Segment horizontal'), icon: <><path d="M3 9h12" />{dot(3, 9)}{dot(15, 9)}</> },
      { name: 'verticalStraightLine', label: msg('Ligne verticale'), icon: <><path d="M9 1v16" />{dot(9, 9)}</> },
      { name: 'priceLine', label: msg('Ligne de prix'), icon: <><path d="M4 12h13M4 6.5h7" />{dot(4, 12)}</> },
      { name: 'anchoredVwap', label: msg('VWAP ancré'), icon: <><path d="M3 14c2.5-1 3.5-6 6.5-6S13 11 16 9" />{dot(3, 14)}</> },
    ],
  },
  {
    id: 'channels',
    label: msg('Canaux et Fibonacci'),
    tools: [
      { name: 'parallelStraightLine', label: msg('Canal parallèle'), icon: <path d="M2 11L14 3M4 15L16 7" /> },
      { name: 'priceChannelLine', label: msg('Canal de prix'), icon: <path d="M2 12L15 5M2 15L15 8M2 9L15 2" /> },
      { name: 'pitchfork', label: msg('Fourche d’Andrews'), icon: <><path d="M2 9h14M7 3h9M7 15h9M7 3v12" />{dot(2, 9)}</> },
      { name: 'schiffPitchfork', label: msg('Fourche de Schiff'), icon: <><path d="M4.5 9H16M7 3h9M7 15h9M7 3v12M2 14l2.5-5" />{dot(2, 14)}</> },
      { name: 'modifiedSchiffPitchfork', label: msg('Fourche de Schiff modifiée'), icon: <><path d="M2 9h14M7 3h9M7 15h9M7 3v12M2 15V3" />{dot(2, 15)}</> },
      { name: 'regressionChannel', label: msg('Canal de régression'), icon: <><path d="M2 13L16 5M2 9L16 1M2 17L16 9" />{dot(5, 12)}{dot(9, 8)}{dot(13, 8)}</> },
      { name: 'fibRetracement', label: msg('Retracement de Fibonacci'), icon: <path d="M2 3h14M2 7h14M2 11h14M2 15h14" /> },
      {
        name: 'fibExtension',
        label: msg('Extension de Fibonacci basée sur la tendance'),
        icon: <path d="M2 15l4-9 3 5M9 3h7M9 7h7M9 11h7M9 15h7" />,
      },
    ],
  },
  {
    id: 'shapes',
    label: msg('Zones et mesure'),
    tools: [
      { name: 'rect', label: msg('Rectangle'), icon: <rect x="3" y="5" width="12" height="8" rx="0.5" /> },
      { name: 'priceRange', label: msg('Mesure : prix, %, bougies et durée'), icon: <path d="M9 2v14M6 5l3-3 3 3M6 13l3 3 3-3M3 2h12M3 16h12" /> },
    ],
  },
  {
    id: 'elliott',
    label: msg('Vagues d’Elliott'),
    tools: [
      { name: 'elliottImpulse', label: msg('Vague d’impulsion (1-2-3-4-5)'), icon: <path d="M1 15l3-6 2 3 5-9 2 4 4-5" /> },
      { name: 'elliottCorrection', label: msg('Vague de correction (A-B-C)'), icon: <path d="M2 3l5 9 3-4 6 8" /> },
      { name: 'elliottTriangle', label: msg('Triangle (A-B-C-D-E)'), icon: <path d="M1 3l3 11 3-8 3 6 3-4 4 2" /> },
      { name: 'elliottCombo', label: msg('Double combinaison (W-X-Y)'), icon: <path d="M2 3l4 8 3-4 7 9" /> },
      { name: 'elliottTripleCombo', label: msg('Triple combinaison (W-X-Y-X-Z)'), icon: <path d="M1 2l3 7 2-3 4 7 2-3 5 6" /> },
    ],
  },
  {
    id: 'notes',
    label: msg('Annotations'),
    tools: [
      { name: 'simpleAnnotation', label: msg('Annotation'), icon: <path d="M4 3h10v8H9l-3 3v-3H4z" /> },
      { name: 'simpleTag', label: msg('Étiquette de prix'), icon: <path d="M2 9l4-4h10v8H6z" /> },
    ],
  },
]);

const MAGNETS: { mode: MagnetMode; label: string }[] = translated([
  { mode: 'normal', label: msg('Aimant coupé') },
  { mode: 'weak_magnet', label: msg('Aimant faible : accroche les prix proches de la bougie') },
  { mode: 'strong_magnet', label: msg("Aimant fort : accroche toujours l'ouverture, le plus haut, le plus bas ou la clôture") },
]);
// The rail's popovers sit to the right of their button.
const POPOVER_GAP = 6;
const MAGNET_ICON = <path d="M5 3v6a4 4 0 0 0 8 0V3M5 3h3v4H5M10 3h3v4h-3" />;
// The chart's candles as the style menu draws them.
const STYLE_ICONS: Record<CandleStyle, ReactNode> = {
  candle_up_stroke: (
    <>
      <path d="M5.5 2.5v13M13 3v12" />
      <rect x="3.5" y="6" width="4" height="6" fill="none" />
      <rect x="11" y="5" width="4" height="7" fill="currentColor" />
    </>
  ),
  candle_solid: (
    <>
      <path d="M5.5 2.5v13M13 3v12" />
      <rect x="3.5" y="6" width="4" height="6" fill="currentColor" />
      <rect x="11" y="5" width="4" height="7" fill="currentColor" />
    </>
  ),
  ohlc: <path d="M5.5 2.5v13M3 6h2.5M5.5 12H8M13 3v12M10.5 5H13M13 11h2.5" />,
  area: <path d="M2 14l4-5 4 2 6-7" />,
  hlc_area: (
    <>
      <path d="M2 11l4-5 4 2 6-6v7l-6 6-4-2-4 5z" fill="currentColor" fillOpacity="0.25" stroke="none" />
      <path d="M2 14l4-5 4 2 6-7" />
    </>
  ),
};
// TradingView's long and short position tools: the target's zone above the entry for a long, below for a short.
const PLAN_TOOLS: Record<Side, { label: string; icon: ReactNode }> = translated({
  LONG: { label: msg('Position longue'), icon: planIcon('var(--color-good)', 'var(--color-critical)') },
  SHORT: { label: msg('Position courte'), icon: planIcon('var(--color-critical)', 'var(--color-good)') },
});
const SIDES = Object.keys(PLAN_TOOLS) as Side[];

function planIcon(top: string, bottom: string) {
  return (
    <>
      <rect x="3" y="2.5" width="12" height="6" fill={top} stroke="none" opacity="0.35" />
      <rect x="3" y="9.5" width="12" height="5" fill={bottom} stroke="none" opacity="0.35" />
      <path d="M3 9h12" strokeWidth="2" />
    </>
  );
}

const buttonClass = 'grid size-8 place-items-center rounded-control';
const idleClass = 'text-ink-2 hover:bg-raised hover:text-ink';
const activeClass = 'bg-raised text-set';
const popoverClass = 'm-0 rounded-[4px] border border-rule bg-panel text-ink shadow-pop';

const Icon = ({ children }: { children: ReactNode }) => (
  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

export const RESET_ICON = (
  <Icon>
    <path d="M14 9a5 5 0 1 1-1.5-3.6M14 3.5V6h-2.5" />
  </Icon>
);

// The chart alone on the whole screen, its indicators off, and back: at the foot of the rail, or of a phone's chart.
export function FullScreenButton({ full, onFull, className }: { full: boolean; onFull: (full: boolean) => void; className: string }) {
  return (
    <button type="button" aria-pressed={full} onClick={() => onFull(!full)} aria-label={t('Plein écran')} title={full ? t('Quitter le plein écran (Échap)') : t('Plein écran, sans les indicateurs')} className={className}>
      <Icon>
        <path d={full ? 'M7 2.5V7H2.5M11 2.5V7h4.5M7 15.5V11H2.5M11 15.5V11h4.5' : 'M2.5 7V2.5H7M11 2.5h4.5V7M2.5 11v4.5H7M15.5 11v4.5H11'} />
      </Icon>
    </button>
  );
}

// Opens a popover to the right of the rail button it belongs to.
const placeBeside = (anchor: HTMLElement | null | undefined, event: ToggleEvent<HTMLDivElement>) => {
  const box = anchor?.getBoundingClientRect();
  if (event.newState !== 'open' || !box) return;
  event.currentTarget.style.left = `${box.right + POPOVER_GAP}px`;
  // In the lower half of the window the popover grows upward from the button's foot, or its last rows fall off the screen.
  const upward = box.top > window.innerHeight / 2;
  event.currentTarget.style.top = upward ? 'auto' : `${box.top}px`;
  event.currentTarget.style.bottom = upward ? `${window.innerHeight - box.bottom}px` : 'auto';
};

function Flyout({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const arrow = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={arrow}
        type="button"
        popoverTarget={id}
        aria-label={t('{label} : tous les outils', { label })}
        title={label}
        className="absolute inset-y-0 -right-3 grid w-4 place-items-center rounded-[2px] text-muted hover:bg-raised hover:text-ink"
      >
        <svg width="6" height="8" viewBox="0 0 6 8" aria-hidden="true">
          <path d="M1 1l4 3-4 3z" fill="currentColor" />
        </svg>
      </button>
      <div id={id} popover="auto" onBeforeToggle={(event) => placeBeside(arrow.current?.parentElement, event)} className={`${popoverClass} min-w-56 p-1`}>
        <p className="px-2 pt-1 pb-1.5 text-2xs text-muted">{label}</p>
        <div role="menu" aria-label={label}>
          {children}
        </div>
      </div>
    </>
  );
}

type FlyoutItemProps = { menu: string; selected: boolean; disabled?: boolean; icon: ReactNode; label: string; onClick: () => void };

function FlyoutItem({ menu, selected, disabled, icon, label, onClick }: FlyoutItemProps) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      disabled={disabled}
      popoverTarget={menu}
      popoverTargetAction="hide"
      onClick={onClick}
      // Neutral, without the accent: the chosen tool in bold on a raised ground, the focus a grey rule.
      className={`flex w-full items-center gap-2.5 rounded-control px-2 py-1.5 text-left hover:bg-raised disabled:opacity-40 disabled:hover:bg-transparent ${selected ? 'bg-raised font-bold text-ink' : 'text-ink-2'}`}
    >
      <span className="text-muted">
        <Icon>{icon}</Icon>
      </span>
      {label}
    </button>
  );
}

function Toggle({ label, title, on, onClick, children }: { label: string; title: string; on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" title={title} aria-label={label} aria-pressed={on} onClick={onClick} className={`${buttonClass} ${on ? activeClass : idleClass}`}>
      <Icon>{children}</Icon>
    </button>
  );
}

type Props = {
  activeTool: DrawingTool | null;
  planSide: Side | null;
  // No last price yet: a plan has no entry to start from.
  canPlan: boolean;
  prefs: DrawingPrefs;
  symbol: string;
  onTool: (tool: DrawingTool) => void;
  onPrefs: (prefs: DrawingPrefs) => void;
  // A side poses or turns the plan, null takes it off.
  onPlan: (side: Side | null) => void;
  onClear: () => void;
  // How the chart draws: its candles and its price scale, at the foot of the rail with the view put back.
  style: StyleControls;
  onReset: () => void;
  full: boolean;
  onFull: (full: boolean) => void;
};
type StyleControls = { candleStyle: CandleStyle; onCandleStyle: (style: CandleStyle) => void; priceScale: PriceScale; onPriceScale: (scale: PriceScale) => void };

// A tool's name as the bar shows it, for the object tree; the tool itself for one the bar does not list.
export const toolLabel = (name: string): string => TOOL_GROUPS.flatMap((group) => group.tools).find((tool) => tool.name === name)?.label ?? name;

export function ToolRail({ activeTool, planSide, canPlan, prefs, symbol, onTool, onPrefs, onPlan, onClear, style, onReset, full, onFull }: Props) {
  // The popovers' ids, unique to this chart.
  const ids = useId();
  const PLAN_MENU = `${ids}-plan`;
  const MAGNET_MENU = `${ids}-magnet`;
  const CLEAR_MENU = `${ids}-clear`;
  const STYLE_MENU = `${ids}-style`;
  const styleTitle = t('Style du graphique : {style}', { style: CANDLE_STYLES[style.candleStyle] });
  const logarithmic = style.priceScale === 'logarithm';
  const clearButton = useRef<HTMLButtonElement>(null);
  const [lastSide, setLastSide] = useState<Side>('LONG');
  const shownSide = planSide ?? lastSide;
  const planTitle = planSide
    ? t('Retirer la {plan}', { plan: PLAN_TOOLS[planSide].label.toLowerCase() })
    : canPlan
      ? t('Poser une {plan}', { plan: PLAN_TOOLS[shownSide].label.toLowerCase() })
      : t("{plan} : pas de dernier prix pour placer l'entrée", { plan: PLAN_TOOLS[shownSide].label });
  const pickSide = (side: Side) => {
    setLastSide(side);
    onPlan(side);
  };
  const pick = (group: Group, tool: DrawingTool) => {
    onPrefs({ ...prefs, recent: { ...prefs.recent, [group.id]: tool } });
    onTool(tool);
  };
  const magnetOn = prefs.magnet !== 'normal';
  return (
    <nav aria-label={t('Outils du graphique')} className="flex h-full flex-col items-center gap-1 px-2 py-2">
      <div className="relative">
        <button
          type="button"
          title={planTitle}
          aria-label={planTitle}
          aria-pressed={planSide !== null}
          disabled={!planSide && !canPlan}
          onClick={() => (planSide ? onPlan(null) : pickSide(shownSide))}
          className={`${buttonClass} ${planSide ? activeClass : idleClass} disabled:opacity-40`}
        >
          <Icon>{PLAN_TOOLS[shownSide].icon}</Icon>
        </button>
        <Flyout id={PLAN_MENU} label={t('Plan de trade')}>
          {SIDES.map((side) => (
            <FlyoutItem
              key={side}
              menu={PLAN_MENU}
              selected={side === planSide}
              disabled={!planSide && !canPlan}
              icon={PLAN_TOOLS[side].icon}
              label={PLAN_TOOLS[side].label}
              onClick={() => pickSide(side)}
            />
          ))}
        </Flyout>
      </div>
      <span className="my-1 h-px w-6 bg-rule" aria-hidden="true" />

      {TOOL_GROUPS.map((group) => {
        const shown =
          group.tools.find((t) => t.name === activeTool) ?? group.tools.find((t) => t.name === prefs.recent[group.id]) ?? group.tools[0]!;
        const active = activeTool === shown.name;
        const menu = `${ids}-${group.id}`;
        return (
          <div key={group.id} className="relative">
            <button
              type="button"
              title={shown.label}
              aria-label={shown.label}
              aria-pressed={active}
              onClick={() => pick(group, shown.name)}
              className={`${buttonClass} ${active ? activeClass : idleClass}`}
            >
              <Icon>{shown.icon}</Icon>
            </button>
            {group.tools.length > 1 && (
              <Flyout id={menu} label={group.label}>
                {group.tools.map((tool) => (
                  // The tool already drawing stays on: only the rail's own button turns it off.
                  <FlyoutItem key={tool.name} menu={menu} selected={tool.name === shown.name} icon={tool.icon} label={tool.label} onClick={() => tool.name !== activeTool && pick(group, tool.name)} />
                ))}
              </Flyout>
            )}
          </div>
        );
      })}

      <span className="my-1 h-px w-6 bg-rule" aria-hidden="true" />
      <div className="relative">
        <Toggle
          label={t('Aimant')}
          title={MAGNETS.find((m) => m.mode === prefs.magnet)?.label ?? ''}
          on={magnetOn}
          onClick={() => onPrefs({ ...prefs, magnet: magnetOn ? 'normal' : prefs.lastMagnet })}
        >
          {MAGNET_ICON}
        </Toggle>
        <Flyout id={MAGNET_MENU} label={t('Aimant')}>
          {MAGNETS.map((m) => (
            <FlyoutItem
              key={m.mode}
              menu={MAGNET_MENU}
              selected={m.mode === prefs.magnet}
              icon={MAGNET_ICON}
              label={m.label}
              onClick={() => onPrefs({ ...prefs, magnet: m.mode, lastMagnet: m.mode === 'normal' ? prefs.lastMagnet : m.mode })}
            />
          ))}
        </Flyout>
      </div>
      <Toggle
        label={t('Verrouiller les tracés')}
        title={prefs.locked ? t('Déverrouiller les tracés') : t('Verrouiller les tracés : plus de déplacement par erreur')}
        on={prefs.locked}
        onClick={() => onPrefs({ ...prefs, locked: !prefs.locked })}
      >
        <rect x="4" y="8" width="10" height="7.5" rx="1" />
        <path d={prefs.locked ? 'M6 8V5.5a3 3 0 0 1 6 0V8' : 'M6 8V5.5a3 3 0 0 1 5.8-1'} />
      </Toggle>
      <Toggle
        label={t('Masquer les tracés')}
        title={prefs.hidden ? t('Afficher les tracés') : t('Masquer les tracés')}
        on={prefs.hidden}
        onClick={() => onPrefs({ ...prefs, hidden: !prefs.hidden })}
      >
        <path d="M1.5 9C4 4.5 14 4.5 16.5 9C14 13.5 4 13.5 1.5 9Z" />
        <circle cx="9" cy="9" r="2" />
        {prefs.hidden && <path d="M3 15L15 3" />}
      </Toggle>
      <button
        ref={clearButton}
        type="button"
        popoverTarget={CLEAR_MENU}
        title={t('Effacer les tracés de cette valeur')}
        aria-label={t('Effacer les tracés de cette valeur')}
        className={`${buttonClass} ${idleClass}`}
      >
        <Icon>
          <path d="M3 5h12M7 5V3h4v2M5 5l1 10h6l1-10" />
        </Icon>
      </button>
      <div id={CLEAR_MENU} popover="auto" onBeforeToggle={(event) => placeBeside(clearButton.current, event)} className={`${popoverClass} w-64 p-3`}>
        <p className="text-ink-2">{t('Effacer tous les tracés de {symbol} ? Ils disparaissent aussi des autres appareils.', { symbol })}</p>
        <div className="mt-2.5 flex justify-end gap-2">
          <button type="button" popoverTarget={CLEAR_MENU} popoverTargetAction="hide" className="btn btn-secondary btn-sm">
            {t('Garder')}
          </button>
          <button
            type="button"
            popoverTarget={CLEAR_MENU}
            popoverTargetAction="hide"
            onClick={onClear}
            className="rounded-control bg-critical px-2.5 py-1 font-bold text-on-critical"
          >
            {t('Effacer')}
          </button>
        </div>
      </div>

      {/* How the chart draws, at the foot of the rail as TradingView keeps its magnet and lock: its candles (the menu
          beside, as a family's), its price scale, its view put back. Out of the top bar since 1 Dec. 2026. */}
      <span className="mt-auto mb-1 h-px w-6 bg-rule" aria-hidden="true" />
      <div className="relative">
        <button type="button" popoverTarget={STYLE_MENU} title={styleTitle} aria-label={styleTitle} className={`${buttonClass} ${idleClass}`}>
          <Icon>{STYLE_ICONS[style.candleStyle]}</Icon>
        </button>
        <Flyout id={STYLE_MENU} label={t('Style du graphique')}>
          {(Object.keys(CANDLE_STYLES) as CandleStyle[]).map((candleStyle) => (
            <FlyoutItem key={candleStyle} menu={STYLE_MENU} selected={candleStyle === style.candleStyle} icon={STYLE_ICONS[candleStyle]} label={CANDLE_STYLES[candleStyle]} onClick={() => style.onCandleStyle(candleStyle)} />
          ))}
        </Flyout>
      </div>
      <button
        type="button"
        aria-pressed={logarithmic}
        aria-label={t('Échelle logarithmique')}
        title={t('Échelle logarithmique (Alt+L)')}
        onClick={() => style.onPriceScale(logarithmic ? 'normal' : 'logarithm')}
        className={`${buttonClass} text-2xs ${logarithmic ? `${activeClass} font-bold` : idleClass}`}
      >
        log
      </button>
      <Toggle
        label={t('Ordres sur le graphique')}
        title={prefs.fillsShown ? t('Masquer les ordres') : t('Afficher les ordres')}
        on={prefs.fillsShown}
        onClick={() => onPrefs({ ...prefs, fillsShown: !prefs.fillsShown })}
      >
        <path d="M9 3v12M7 6h4v6H7Z" />
        <path d="M1.5 7l3 2-3 2Z M16.5 7l-3 2 3 2Z" />
      </Toggle>
      <button type="button" onClick={onReset} aria-label={t('Réinitialiser la vue')} title={t('Réinitialiser la vue (Alt+R)')} className={`${buttonClass} ${idleClass}`}>
        {RESET_ICON}
      </button>
      <FullScreenButton full={full} onFull={onFull} className={`${buttonClass} ${full ? activeClass : idleClass}`} />
    </nav>
  );
}
