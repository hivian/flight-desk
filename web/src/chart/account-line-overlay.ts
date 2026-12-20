import { registerOverlay, type Overlay, type OverlayFigure } from 'klinecharts';
import { msg, translated } from '../../../shared/i18n.ts';
import { LEVEL_STYLE, levelTagColors } from '../plan-levels.ts';
import type { Tokens } from '../tokens.ts';
import { ACCOUNT_LINE_OVERLAY, type AccountLine, type AccountLineData } from './account-lines.ts';
import type { AxisTag } from './axis-tags.ts';
import { LABEL_INSET, tagFigure, tagWidth, type TagColors } from './theme.ts';

const CHIP_GAP = 2;
// Where an off-screen line's tag waits, from the pane's edge.
const EDGE_INSET = 4;
const GRAB_HALF = 5;
const PREVIEW_DASH = [4, 4];

type Look = { line: string; tag: TagColors };

function lookOf(kind: AccountLine['kind'], t: Tokens): Look {
  if (kind === 'position') return { line: t['ink-2'], tag: { fill: t.raised, ink: t.ink, border: t['ink-2'] } };
  // A price alert in amber, apart from the orders' colours.
  if (kind === 'alert') return { line: t.warning, tag: { fill: t.raised, ink: t.ink, border: t.warning } };
  return { line: t[LEVEL_STYLE[kind].color], tag: levelTagColors(kind, t) };
}

const pnlColors = (gain: boolean, t: Tokens): TagColors =>
  gain ? { fill: t.good, ink: t['on-fill'] } : { fill: t.critical, ink: t['on-critical'] };

// The buttons at a line's end, each a figure its click is told by: a dragged order's confirm and discard, the
// position's close, a desk order's cancel, a price alert's removal.
export const LINE_BUTTON = { confirm: 'confirm', discard: 'discard', close: 'close', cancel: 'cancel', remove: 'remove' } as const;
type LineButton = (typeof LINE_BUTTON)[keyof typeof LINE_BUTTON];
// Each told by its word, not by its colour alone: confirm the drag, put it back, close the position, cancel the order,
// remove the alert.
const BUTTON_TEXT = translated<Record<LineButton, string>>({ confirm: '✓', discard: '↺', close: msg('Solder'), cancel: msg('Annuler'), remove: msg('Supprimer') });

function buttonsOf(data: AccountLineData): { key: LineButton; colors: TagColors }[] {
  const t = data.tokens;
  if (data.drafted) {
    return [
      { key: LINE_BUTTON.confirm, colors: { fill: t.good, ink: t['on-fill'] } },
      { key: LINE_BUTTON.discard, colors: { fill: t.raised, ink: t.ink, border: t['ink-2'] } },
    ];
  }
  if (data.closable) return [{ key: LINE_BUTTON.close, colors: { fill: t.critical, ink: t['on-critical'] } }];
  if (data.alertId) return [{ key: LINE_BUTTON.remove, colors: { fill: t.raised, ink: t.ink, border: t['ink-2'] } }];
  // A desk order at IBKR: its cross cancels it.
  return data.editable && !data.preview ? [{ key: LINE_BUTTON.cancel, colors: { fill: t.raised, ink: t.ink, border: t['ink-2'] } }] : [];
}

function labelFigures(x: number, y: number, data: AccountLineData, look: Look): OverlayFigure[] {
  const { tokens, pnl, label } = data;
  // The tag of a desk order is its handle: grabbing it drags the line.
  const figures: OverlayFigure[] = [{ ...tagFigure(x, y, label, look.tag, tokens), ignoreEvent: !data.editable }];
  let next = x + tagWidth(label, tokens) + CHIP_GAP;
  if (pnl) {
    figures.push(tagFigure(next, y, pnl.text, pnlColors(pnl.gain, tokens), tokens));
    next += tagWidth(pnl.text, tokens) + CHIP_GAP;
  }
  for (const button of buttonsOf(data)) {
    figures.push({ ...tagFigure(next, y, BUTTON_TEXT[button.key], button.colors, tokens), key: button.key, ignoreEvent: false });
    next += tagWidth(BUTTON_TEXT[button.key], tokens) + CHIP_GAP;
  }
  return figures;
}

const labelWidth = (data: AccountLineData) =>
  tagWidth(data.label, data.tokens) +
  (data.pnl ? CHIP_GAP + tagWidth(data.pnl.text, data.tokens) : 0) +
  buttonsOf(data).reduce((width, button) => width + CHIP_GAP + tagWidth(BUTTON_TEXT[button.key], data.tokens), 0);

// Its price on the axis, stacked with the pane's other tags (axis-tags.ts); none off the prices shown, where its tag on
// the pane already waits at the edge.
export function accountLineAxisTags(overlay: Overlay): AxisTag[] {
  const data = overlay.extendData as AccountLineData | undefined;
  const value = overlay.points[0]?.value;
  return data && value !== undefined ? [{ value, text: data.priceText, colors: lookOf(data.kind, data.tokens).tag, edge: false }] : [];
}

export function registerAccountLineOverlay(): void {
  registerOverlay<AccountLineData>({
    name: ACCOUNT_LINE_OVERLAY,
    totalStep: 2,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      const data = overlay.extendData;
      const y = coordinates[0]?.y;
      if (!data || y === undefined) return [];
      const look = lookOf(data.kind, data.tokens);
      // Out of the prices shown, the line is not lost: its tag waits at the edge it went past, pointing there.
      if (y < 0 || y > bounding.height) {
        const above = y < 0;
        const edgeY = above ? EDGE_INSET : bounding.height - EDGE_INSET;
        const text = `${above ? '▲' : '▼'} ${data.label} ${data.priceText}`;
        return [{ ...tagFigure(bounding.width - LABEL_INSET - tagWidth(text, data.tokens), edgeY, text, look.tag, data.tokens, { baseline: above ? 'top' : 'bottom' }), ignoreEvent: true }];
      }
      // A desk order's line is grabbed within a few pixels of it, not on its single pixel alone.
      const grab: OverlayFigure[] = data.editable
        ? [{ type: 'rect', attrs: { x: 0, y: y - GRAB_HALF, width: bounding.width, height: 2 * GRAB_HALF }, styles: { style: 'fill', color: 'transparent' } }]
        : [];
      return [
        ...grab,
        {
          type: 'line',
          ignoreEvent: !data.editable,
          attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] },
          styles: { style: data.preview || data.alertId ? 'dashed' : 'solid', dashedValue: PREVIEW_DASH, color: look.line, size: 1 },
        },
        ...labelFigures(bounding.width - LABEL_INSET - labelWidth(data), y, data, look),
      ];
    },
  });
}
