import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_BENCHMARK,
  defaultSetting,
  entryOf,
  lineLabels,
  paneControls,
  LINE_WIDTHS,
  periodList,
  withParams,
  type ColorChoice,
  type IndicatorName,
  type IndicatorSetting,
  type Level,
  type Param,
} from '../chart/indicator-catalog.ts';
import { ColorPicker, swatchStyle } from '../chart/ColorPicker.tsx';
import { legendIcon, type LegendAction } from '../chart/use-indicators.ts';
import { formatFixed } from '../format.ts';
import { usePhone } from '../shell/use-phone.ts';
import { Cross, Dialog, Menu, Segmented } from '../ui.tsx';
import { msg, t } from '../../../shared/i18n.ts';
import { DashButton } from '../chart/DashButton.tsx';
import type { DrawingDash } from '../../../shared/schemas.ts';

const MENU_ITEM = 'rounded-control px-2 py-1.5 text-left text-ink-2 hover:bg-raised hover:text-ink';
const PERIOD: Param = { label: msg('Période'), min: 1, max: 500, step: 1 };
// The periods traders use most, offered first when a line is added: a moving average taken off comes back with them.
const USUAL_PERIODS = [20, 50, 100, 200, 9, 10, 21];

type Props = {
  setting: IndicatorSetting | null;
  // The chart's indicators, in their order: where this one's pane can go among them.
  panes: readonly IndicatorSetting[];
  // What the legend's buttons do on the desk; a phone has them here.
  onAction: (name: IndicatorName, action: LegendAction) => void;
  // The stocks a comparative strength can be read against: those the desk follows.
  benchmarks: readonly { symbol: string; name: string }[];
  onChange: (setting: IndicatorSetting) => void;
  // The settings on screen kept as the ones the indicator takes when added.
  onSaveDefault: (setting: IndicatorSetting) => void;
  onClose: () => void;
};

// The chart follows every change at once; cancelling, by its button, Escape or a click beside, puts back what was
// there when the window opened.
export function IndicatorSettings({ setting, panes, onAction, benchmarks, onChange, onSaveDefault, onClose }: Props) {
  const phone = usePhone();
  const opened = useRef<IndicatorSetting | null>(null);
  useEffect(() => {
    // Taken once, when the window opens on an indicator.
    opened.current = setting;
  }, [setting?.name]);
  const cancel = () => {
    if (opened.current) onChange(opened.current);
    onClose();
  };
  return (
    <Dialog open={setting !== null} label={t("Réglages de l'indicateur")} onClose={cancel} movable className="mt-[12vh] w-[min(460px,calc(100vw-32px))]">
      {setting && <SettingsPanel key={setting.name} actions={phone && <PaneActions setting={setting} panes={panes} onAction={onAction} onClose={onClose} />} setting={setting} benchmarks={benchmarks} onChange={onChange} onSaveDefault={onSaveDefault} onCancel={cancel} onClose={onClose} />}
    </Dialog>
  );
}

// On a phone, what the legend's buttons do on the desk, each named: taken off, the indicator's window goes with it.
function PaneActions({ setting, panes, onAction, onClose }: { setting: IndicatorSetting; panes: Props['panes']; onAction: Props['onAction']; onClose: () => void }) {
  const state = { visible: setting.visible, collapsed: setting.collapsed ?? false };
  const { collapse, up, down } = paneControls(panes, setting.name);
  const button = (action: LegendAction, label: string, disabled = false) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        onAction(setting.name, action);
        if (action === 'remove') onClose();
      }}
      className={`grid min-h-15 justify-items-center gap-1 rounded-control border border-rule bg-raised py-2 text-xs disabled:opacity-40 ${action === 'remove' ? 'text-critical-ink' : 'text-ink'}`}
    >
      <svg width="20" height="20" viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1">
        <path d={legendIcon(action, state)} />
      </svg>
      {label}
    </button>
  );
  return (
    <div role="group" aria-label={t('Sur le graphique')} className="grid auto-cols-fr grid-flow-col gap-1.5">
      {button('visibility', state.visible ? t('Masquer') : t('Afficher'))}
      {collapse && button('collapse', state.collapsed ? t('Déplier') : t('Replier'))}
      {collapse && button('up', t('Monter'), !up)}
      {collapse && button('down', t('Descendre'), !down)}
      {button('remove', t('Retirer'))}
    </div>
  );
}

const parse = (text: string, { min, max, step }: Param) => {
  const value = Number(text.replace(',', '.').trim());
  if (text.trim() === '' || !Number.isFinite(value) || value < min || value > max) return null;
  return step >= 1 && !Number.isInteger(value) ? null : value;
};
const shownValue = (value: number) => (Number.isInteger(value) ? String(value) : formatFixed(value, 2).replace(/0$/, ''));

type PanelProps = { actions: ReactNode; setting: IndicatorSetting; benchmarks: Props['benchmarks']; onChange: (s: IndicatorSetting) => void; onSaveDefault: (s: IndicatorSetting) => void; onCancel: () => void; onClose: () => void };

function SettingsPanel({ actions, setting, benchmarks, onChange, onSaveDefault, onCancel, onClose }: PanelProps) {
  // The settings last saved as the default, as JSON: said until they change again.
  const [savedDefault, setSavedDefault] = useState<string | null>(null);
  const defaultsMenu = useId();
  const [texts, setTexts] = useState(() => setting.params.map(shownValue));
  const entry = entryOf(setting.name);
  const periods = periodList(entry);
  const specs = periods !== null ? texts.map(() => PERIOD) : (entry.params as readonly Param[]);
  const labels = lineLabels(entry, setting.params);
  const invalid = texts.map((text, i) => parse(text, specs[i]!) === null);
  const levelSpec: Param | null = entry.levels ? { label: t('Niveau'), min: entry.levels.min, max: entry.levels.max, step: 0 } : null;
  const [levelTexts, setLevelTexts] = useState(() => (setting.levels ?? []).map((level) => shownValue(level.value)));
  const levelInvalid = levelTexts.map((text) => levelSpec !== null && parse(text, levelSpec) === null);
  const editLevel = (i: number, patch: Partial<Level>) =>
    onChange({ ...setting, levels: setting.levels?.map((level, j) => (j === i ? { ...level, ...patch } : level)) });
  const typeLevel = (i: number, text: string) => {
    setLevelTexts(levelTexts.map((t, j) => (j === i ? text : t)));
    const value = levelSpec ? parse(text, levelSpec) : null;
    if (value !== null) editLevel(i, { value });
  };

  const editParams = (next: string[], patch: Partial<IndicatorSetting> = {}) => {
    setTexts(next);
    const values = next.map((text, i) => parse(text, periods !== null ? PERIOD : specs[i]!));
    if (values.every((v): v is number => v !== null)) onChange(withParams({ ...setting, ...patch }, values));
  };
  // Taking a line off shifts the ones after it: their colours and hidden marks follow them. Not while a value is out of
  // bounds: the change waits for the values, and the shift would be lost on the way.
  const removeLine = (line: number) =>
    editParams(
      texts.filter((_, j) => j !== line),
      {
        colors: setting.colors.filter((_, j) => j !== line),
        hiddenLines: (setting.hiddenLines ?? []).filter((h) => h !== line).map((h) => (h > line ? h - 1 : h)),
        ...(setting.dashes ? { dashes: setting.dashes.filter((_, j) => j !== line) } : {}),
      },
    );
  const nextPeriod = USUAL_PERIODS.find((p) => !setting.params.includes(p)) ?? Math.min(PERIOD.max, (setting.params.at(-1) ?? 10) * 2);
  const reset = () => {
    const defaults = defaultSetting(setting.name);
    setTexts(defaults.params.map(shownValue));
    setLevelTexts((defaults.levels ?? []).map((level) => shownValue(level.value)));
    onChange({ ...defaults, visible: setting.visible });
  };
  const setColor = (line: number, color: ColorChoice) => onChange({ ...setting, colors: setting.colors.map((c, i) => (i === line ? color : c)) });
  // A line plain, dashed or dotted: kept by index, plain left out.
  const setDash = (line: number, dash: DrawingDash) => {
    const dashes = Array.from({ length: setting.colors.length }, (_, i) => (i === line ? dash : (setting.dashes?.[i] ?? 'solid')));
    onChange({ ...setting, dashes: dashes.some((d) => d !== 'solid') ? dashes : undefined });
  };
  const showLine = (line: number, shown: boolean) => {
    const hidden = (setting.hiddenLines ?? []).filter((i) => i !== line);
    onChange({ ...setting, hiddenLines: shown ? hidden : [...hidden, line] });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="grid gap-4 p-4"
    >
      <header>
        <h2 className="flex items-center gap-2 font-bold">
          <span className="flex gap-0.5" aria-hidden="true">
            {setting.colors.map((color, i) => (
              <span key={i} className="size-2.5 rounded-full" style={swatchStyle(color)} />
            ))}
          </span>
          {entry.label}
        </h2>
        {/* Left to the catalogue on a phone: the actions come first there. */}
        <p className="mt-0.5 text-2xs text-ink-2 max-desk:hidden">{entry.description}</p>
      </header>

      {actions}

      {specs.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-2xs text-muted">{periods !== null ? t('Une ligne par période') : t('Paramètres')}</legend>
          {texts.map((text, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-center gap-3">
              <span className="flex items-center gap-2 text-ink-2">
                {periods !== null && (
                  <input
                    type="checkbox"
                    aria-label={t('Afficher la période {n}', { n: i + 1 })}
                    checked={!setting.hiddenLines?.includes(i)}
                    onChange={(event) => showLine(i, event.target.checked)}
                    style={{ accentColor: swatchStyle(setting.colors[i]).background }}
                  />
                )}
                <label htmlFor={`param-${i}`}>
                  {t(specs[i]!.label)}
                  {periods !== null && texts.length > 1 ? ` ${i + 1}` : ''}
                </label>
              </span>
              {specs[i]!.choices ? (
                <select
                  id={`param-${i}`}
                  value={text}
                  onChange={(event) => editParams(texts.map((t, j) => (j === i ? event.target.value : t)))}
                  className="rounded-control border border-rule bg-raised px-2 py-1 focus:border-set focus:outline-none"
                >
                  {specs[i]!.choices!.map((choice, v) => (
                    <option key={choice} value={String(v)}>
                      {choice}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`param-${i}`}
                  inputMode="decimal"
                  value={text}
                  aria-invalid={invalid[i]}
                  onChange={(event) => editParams(texts.map((t, j) => (j === i ? event.target.value : t)))}
                  className={`rounded-control border bg-raised px-2 py-1 text-right tabular-nums focus:outline-none ${
                    invalid[i] ? 'border-critical' : 'border-rule focus:border-set'
                  }`}
                />
              )}
              {periods !== null ? (
                <div className="flex items-center gap-2">
                  <ColorPicker label={t('Couleur de la période {n}', { n: i + 1 })} value={setting.colors[i]} onChange={(c) => setColor(i, c)} />
                  <DashButton of={t('la période {n}', { n: i + 1 })} dash={setting.dashes?.[i] ?? 'solid'} onChange={(dash) => setDash(i, dash)} />
                  <button
                    type="button"
                    disabled={texts.length === 1 || invalid.some(Boolean)}
                    aria-label={t('Retirer la période {n}', { n: i + 1 })}
                                      title={invalid.some(Boolean) ? t('Corrige d’abord la valeur hors limites') : undefined}
                    onClick={() => removeLine(i)}
                    className={`rounded-control px-1 text-muted hover:text-ink disabled:opacity-40 ${texts.length === 1 ? 'invisible' : ''}`}
                  >
                    <Cross />
                  </button>
                </div>
              ) : (
                <span />
              )}
            </div>
          ))}
          {periods !== null && texts.length < periods && (
            <button
              type="button"
              onClick={() => editParams([...texts, String(nextPeriod)])}
              className="justify-self-start rounded-control border border-rule px-2.5 py-1 text-2xs text-ink-2 hover:border-set hover:text-ink"
            >
              {t('+ Ajouter une moyenne ({period})', { period: String(nextPeriod) })}
            </button>
          )}
          {invalid.some(Boolean) && (
            <p className="text-2xs text-critical-ink">
              {t('Valeur hors limites : {which}.', { which: specs.map((s, i) => (invalid[i] ? t('{label} de {min} à {max}', { label: t(s.label), min: s.min, max: s.max }) : null)).filter(Boolean).join(', ') })}
            </p>
          )}
        </fieldset>
      )}

      {entry.benchmark && (
        <label className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
          <span className="text-ink-2">{t('Comparé à')}</span>
          <select value={setting.benchmark ?? DEFAULT_BENCHMARK} onChange={(event) => onChange({ ...setting, benchmark: event.target.value })} className="field max-w-60 px-2 py-1">
            {[...benchmarks.filter((b) => b.symbol === DEFAULT_BENCHMARK), ...benchmarks.filter((b) => b.symbol !== DEFAULT_BENCHMARK).sort((a, b) => a.symbol.localeCompare(b.symbol))].map((b) => (
              <option key={b.symbol} value={b.symbol}>
                {b.symbol} · {b.name}
              </option>
            ))}
            {!benchmarks.some((b) => b.symbol === (setting.benchmark ?? DEFAULT_BENCHMARK)) && <option value={setting.benchmark ?? DEFAULT_BENCHMARK}>{setting.benchmark ?? DEFAULT_BENCHMARK}</option>}
          </select>
        </label>
      )}

      {periods === null && labels.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-2xs text-muted">{t('Couleurs')}</legend>
          {labels.map((label, i) => (
            <div key={label} className="flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-ink-2">
                <input
                  type="checkbox"
                  checked={!setting.hiddenLines?.includes(i)}
                  onChange={(event) => showLine(i, event.target.checked)}
                  // Each line's box in that line's colour.
                  style={{ accentColor: swatchStyle(setting.colors[i]).background }}
                />
                {label}
              </label>
              <span className="flex items-center gap-1">
                <DashButton of={label} dash={setting.dashes?.[i] ?? 'solid'} onChange={(dash) => setDash(i, dash)} />
                <ColorPicker label={t('Couleur de {line}', { line: label })} value={setting.colors[i]} onChange={(c) => setColor(i, c)} />
              </span>
            </div>
          ))}
        </fieldset>
      )}

      {levelSpec && entry.levels && setting.levels && (
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-2xs text-muted">{t('Niveaux, de {min} à {max}', { min: entry.levels.min, max: entry.levels.max })}</legend>
          {setting.levels.map((level, i) => {
            const label = entry.levels!.labels[i] ?? t('Niveau {n}', { n: i + 1 });
            return (
              <div key={label} className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-center gap-3">
                <label className="flex items-center gap-2 text-ink-2">
                  <input type="checkbox" checked={level.visible} onChange={(event) => editLevel(i, { visible: event.target.checked })} className="accent-[var(--color-set)]" />
                  {label}
                </label>
                <input
                  aria-label={t('Valeur du niveau {level}', { level: label })}
                  inputMode="decimal"
                  value={levelTexts[i] ?? ''}
                  disabled={!level.visible}
                  aria-invalid={levelInvalid[i]}
                  onChange={(event) => typeLevel(i, event.target.value)}
                  className={`rounded-control border bg-raised px-2 py-1 text-right tabular-nums focus:outline-none disabled:opacity-50 ${
                    levelInvalid[i] ? 'border-critical' : 'border-rule focus:border-set'
                  }`}
                />
                <ColorPicker label={t('Couleur du niveau {level}', { level: label })} value={level.color} onChange={(color) => editLevel(i, { color })} />
              </div>
            );
          })}
        </fieldset>
      )}

      {labels.length > 0 && !entry.dots && !entry.bars && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-2">{t('Épaisseur des lignes')}</span>
          <Segmented
            label={t('Épaisseur des lignes')}
            size="sm"
            options={LINE_WIDTHS.map((width) => ({ value: width, label: formatFixed(width, width % 1 ? 1 : 0) }))}
            value={setting.width}
            onChange={(width) => onChange({ ...setting, width })}
          />
        </div>
      )}

      {!actions && (
        <label className="flex items-center gap-2 text-ink-2">
          <input type="checkbox" checked={setting.visible} onChange={(event) => onChange({ ...setting, visible: event.target.checked })} className="accent-[var(--color-set)]" />
          {t('Afficher sur le graphique')}
        </label>
      )}

      <footer className="flex items-center gap-2 border-t border-rule pt-3">
        {/* TradingView's « Defaults » button: the settings on screen kept as the indicator's own, or the desk's put back. */}
        <Menu
          id={defaultsMenu}
          label={t('Réglages par défaut')}
          button={
            <>
              {t('Défauts')}
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4">
                <path d="M2 4l3 3 3-3" />
              </svg>
            </>
          }
        >
          <div className="grid w-56 gap-0.5">
            <button
              type="button"
              popoverTarget={defaultsMenu}
              popoverTargetAction="hide"
              onClick={() => {
                onSaveDefault(setting);
                setSavedDefault(JSON.stringify(setting));
              }}
              title={t('L’indicateur prendra ces réglages à chaque ajout.')}
              className={MENU_ITEM}
            >
              {t('Enregistrer par défaut')}
            </button>
            <button type="button" popoverTarget={defaultsMenu} popoverTargetAction="hide" onClick={reset} className={MENU_ITEM}>
              {t('Valeurs par défaut')}
            </button>
          </div>
        </Menu>
        <span role="status" className="mr-auto text-2xs text-ink-2">
          {savedDefault === JSON.stringify(setting) && t('Défaut enregistré.')}
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="btn btn-secondary"
        >
          {t('Annuler')}
        </button>
        <button type="submit" className="btn btn-primary">
          {t('Valider')}
        </button>
      </footer>
    </form>
  );
}
