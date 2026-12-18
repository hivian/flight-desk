import { useEffect, useRef, useState } from 'react';
import { ColorPicker } from './ColorPicker.tsx';
import { formatFixed, formatRatio, parseDecimal } from '../format.ts';
import { Dialog, Segmented } from '../ui.tsx';
import { DEFAULT_FIB, EXTEND_LABEL, FIB_EXTENDS, FIB_WIDTHS, type FibKind, type FibStyle } from './fib.ts';
import { templatesOf, withoutTemplate, withTemplate, type ToolTemplate } from './tool-templates.ts';
import { ToolTemplateMenu } from './ToolTemplateMenu.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';

const TITLE: Record<FibKind, string> = translated({ retracement: msg('Retracement de Fibonacci'), extension: msg('Extension de Fibonacci basée sur la tendance') });
const levelText = formatRatio;

type Props = {
  kind: FibKind | null;
  settings: Record<FibKind, FibStyle>;
  onChange: (kind: FibKind, style: FibStyle) => void;
  templates: readonly ToolTemplate[];
  onTemplates: (templates: ToolTemplate[]) => void;
  onClose: () => void;
};

// The Fibonacci tool's settings, as TradingView's: each level shown or not, its ratio and colour, then the bands, the
// labels, the width of the lines and how far they run. Every drawing of the tool follows at once; cancelling, by its
// button, Escape or a click beside, puts back the settings it opened on.
export function FibSettings({ kind, settings, onChange, templates, onTemplates, onClose }: Props) {
  const opened = useRef<FibStyle | null>(null);
  useEffect(() => {
    opened.current = kind ? settings[kind] : null;
    // Taken once, when the dialog opens on a tool: the changes made in it are not what cancelling goes back to.
  }, [kind]);
  const cancel = () => {
    if (kind && opened.current) onChange(kind, opened.current);
    onClose();
  };
  return (
    <Dialog open={kind !== null} label={kind ? TITLE[kind] : 'Fibonacci'} onClose={cancel} movable className="mt-[8vh] w-[min(520px,calc(100vw-32px))]">
      {kind && (
        <Panel
          key={kind}
          kind={kind}
          style={settings[kind]}
          onChange={(style) => onChange(kind, style)}
          templates={templatesOf(templates, kind)}
          onSaveTemplate={(name) => onTemplates(withTemplate(templates, { tool: kind, name, style: settings[kind] }))}
          onRemoveTemplate={(name) => onTemplates(withoutTemplate(templates, kind, name))}
          onCancel={cancel}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

type PanelProps = {
  kind: FibKind;
  style: FibStyle;
  onChange: (style: FibStyle) => void;
  templates: readonly { name: string; style: FibStyle }[];
  onSaveTemplate: (name: string) => void;
  onRemoveTemplate: (name: string) => void;
  onCancel: () => void;
  onClose: () => void;
};

function Panel({ kind, style, onChange, templates, onSaveTemplate, onRemoveTemplate, onCancel, onClose }: PanelProps) {
  const [texts, setTexts] = useState(() => style.levels.map((l) => levelText(l.value)));
  const setLevel = (i: number, patch: Partial<FibStyle['levels'][number]>) =>
    onChange({ ...style, levels: style.levels.map((level, j) => (j === i ? { ...level, ...patch } : level)) });
  const typeLevel = (i: number, text: string) => {
    setTexts(texts.map((t, j) => (j === i ? text : t)));
    const value = parseDecimal(text);
    if (value !== null && Number.isFinite(value)) setLevel(i, { value });
  };
  // A template or the defaults applied: the ratios typed follow.
  const apply = (next: FibStyle) => {
    setTexts(next.levels.map((l) => levelText(l.value)));
    onChange(next);
  };
  const check = (label: string, checked: boolean, change: (checked: boolean) => void) => (
    <label className="flex items-center gap-2 text-ink-2">
      <input type="checkbox" checked={checked} onChange={(event) => change(event.target.checked)} className="accent-[var(--color-set)]" />
      {label}
    </label>
  );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="grid gap-4 p-4"
    >
      <h2 className="font-bold text-ink">{TITLE[kind]}</h2>
      <fieldset className="grid grid-cols-2 gap-x-5 gap-y-2">
        <legend className="mb-1.5 text-2xs text-muted">{t('Niveaux')}</legend>
        {style.levels.map((level, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={t('Afficher le niveau {level}', { level: texts[i]! })}
              checked={level.visible}
              onChange={(event) => setLevel(i, { visible: event.target.checked })}
              style={{ accentColor: level.color.startsWith('#') ? level.color : undefined }}
            />
            <input
              aria-label={t('Ratio du niveau {n}', { n: i + 1 })}
              inputMode="decimal"
              value={texts[i]}
              onChange={(event) => typeLevel(i, event.target.value)}
              className="w-20 field px-2 py-1 text-right tabular-nums"
            />
            <ColorPicker label={t('Couleur du niveau {level}', { level: texts[i]! })} value={level.color} onChange={(color) => setLevel(i, { color })} />
          </div>
        ))}
      </fieldset>

      <fieldset className="grid gap-2.5 border-t border-rule pt-3">
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {check(t('Fond entre les niveaux'), style.fill, (fill) => onChange({ ...style, fill }))}
          {check(t('Ratios'), style.ratios, (ratios) => onChange({ ...style, ratios }))}
          {check(t('Prix'), style.prices, (prices) => onChange({ ...style, prices }))}
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-2">{t('Prolonger les lignes')}</span>
          <Segmented
            label={t('Prolonger les lignes')}
            options={FIB_EXTENDS.map((value) => ({ value, label: EXTEND_LABEL[value] }))}
            value={style.extend}
            onChange={(extend) => onChange({ ...style, extend })}
            size="sm"
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-2">{t('Épaisseur des lignes')}</span>
          <Segmented
            label={t('Épaisseur des lignes')}
            options={FIB_WIDTHS.map((value) => ({ value, label: formatFixed(value, value % 1 ? 1 : 0) }))}
            value={style.width}
            onChange={(width) => onChange({ ...style, width })}
            size="sm"
          />
        </div>
      </fieldset>

      <div className="flex items-center justify-between gap-2 border-t border-rule pt-3">
        <ToolTemplateMenu templates={templates} onApply={apply} onDefault={() => apply(DEFAULT_FIB[kind])} onSave={onSaveTemplate} onRemove={onRemoveTemplate} />
        <div className="flex gap-2">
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
        </div>
      </div>
    </form>
  );
}
