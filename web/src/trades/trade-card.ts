import { formatMoney, formatPct, formatQuote, formatR } from '../../../shared/format.ts';
import type { ListingCurrency, Side, TradeSummary } from '../../../shared/schemas.ts';
import { DAY_MONTH_YEAR } from '../format.ts';
import { t } from '../../../shared/i18n.ts';

// A closed trade as a picture to share, as crypto brokers give one (MEXC, Binance), in the desk's own idiom: a cockpit
// display in its screwed bezel, the desk's mark beside its stencilled name, the stock's side as an annunciator lamp,
// the result lit as a readout, and a price line behind on the right, rising for a gain and falling for a loss, ending
// on the exit. Its own look, the night cockpit's, whatever the theme on screen.

export type CardOptions = { amount: boolean; r: boolean };
export type CardFigures = {
  symbol: string;
  side: Side;
  gain: boolean;
  move: string;
  amount: string | null;
  r: string | null;
  entry: string;
  exit: string;
  closed: string;
};

// The figures the card shows; none for a trade still open or without its entry (opened before the fills were kept).
export function cardFigures(trade: TradeSummary, currency: ListingCurrency, options: CardOptions): CardFigures | null {
  if (trade.closedAt === null || trade.entryPrice === null || trade.exitPrice === null || trade.entryPrice <= 0) return null;
  const sign = trade.side === 'LONG' ? 1 : -1;
  // The price's move the trade's way: the stock's own, before fees, whatever the size.
  const move = (sign * (trade.exitPrice - trade.entryPrice) * 100) / trade.entryPrice;
  return {
    symbol: trade.symbol,
    side: trade.side,
    gain: move >= 0,
    move: formatPct(move, 2, true),
    amount: options.amount && trade.pnl !== null ? formatMoney(trade.pnl, currency, true) : null,
    r: options.r && trade.r !== null ? formatR(trade.r, true) : null,
    entry: formatQuote(trade.entryPrice),
    exit: formatQuote(trade.exitPrice),
    closed: DAY_MONTH_YEAR.format(trade.closedAt),
  };
}

// ANT_long_2026-11-24.png: the stock, the side, the day it closed.
export function cardName(trade: TradeSummary): string {
  const day = new Date(trade.closedAt ?? trade.openedAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${trade.symbol.replace(/[^A-Za-z0-9.!-]/g, '_')}_${trade.side === 'LONG' ? 'long' : 'short'}_${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}.png`;
}

// The showcase's avionics panel, and the mark's own colours.
const PANEL = { top: '#30373d', bottom: '#22282d', seamDark: '#20252a', seamLight: '#434b53', bezel: '#15191c', glass: '#1a1f23', screw: '#6f787f' };
const INK = { engrave: '#e8e9e4', engrave2: '#b9bfbf', muted: '#8e979b' };
const LAMP = {
  green: { ink: '#4fd889', glow: 'rgba(79, 216, 137, 0.55)', fill: ['#17291f', '#122019'], border: '#24452f' },
  red: { ink: '#ff8a80', glow: 'rgba(255, 138, 128, 0.55)', fill: ['#2e1816', '#231210'], border: '#55302c' },
} as const;
const MARK = { ring: '#15191c', ringEdge: '#4a535a', sky: '#3f7fa5', ground: '#8b5632', line: '#f3f4ef', aircraft: '#f4c534' };
const SANS = '"Atkinson Hyperlegible", ui-sans-serif, system-ui, sans-serif';
const STENCIL = '"Saira Stencil One", "Arial Narrow", sans-serif';
// 1200 by 675, the size a message or a post shows whole, drawn twice as fine.
const WIDTH = 1200;
const HEIGHT = 675;
const SCALE = 2;
const BEZEL = { x: 28, y: 28, w: WIDTH - 56, h: HEIGHT - 56, radius: 22 };
const LEFT = 84;
// The mark beside the name, its outer radius.
const MARK_RADIUS = 22;

// The mark's horizon in its 64-unit box, rising left to right: mirrored, it falls.
const HORIZON = 'M0 47 L10 45 L17 48 L25 41.5 L32 44 L40 37 L47 39 L64 26';

// The mark drawn large, centred on (cx, cy) with an outer radius of `radius`, its horizon the trade's way.
function drawMark(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number) {
  const unit = radius / 31;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(unit, unit);
  ctx.translate(-32, -32);
  // The ring, a dial in its case.
  ctx.beginPath();
  ctx.arc(32, 32, 31, 0, Math.PI * 2);
  ctx.fillStyle = MARK.ring;
  ctx.fill();
  ctx.lineWidth = 0.6;
  ctx.strokeStyle = MARK.ringEdge;
  ctx.stroke();
  // Sky and ground within the dial, the price line between them.
  ctx.save();
  ctx.beginPath();
  ctx.arc(32, 32, 25, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = MARK.sky;
  ctx.fillRect(0, 0, 64, 64);
  ctx.save();
  ctx.fillStyle = MARK.ground;
  ctx.fill(new Path2D(`${HORIZON} V64 H0 Z`));
  ctx.strokeStyle = MARK.line;
  ctx.lineWidth = 1.8;
  ctx.lineJoin = 'round';
  ctx.stroke(new Path2D(HORIZON));
  ctx.restore();
  // The pitch ladder's two marks.
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = 1.2;
  ctx.lineCap = 'round';
  ctx.stroke(new Path2D('M26 17h12M28.5 22h7'));
  ctx.globalAlpha = 1;
  ctx.restore();
  // The index at the top, the aircraft over the horizon, outlined dark so that it never melts into the line.
  ctx.fillStyle = MARK.line;
  ctx.fill(new Path2D('M32 6.5l-3-4.5h6z'));
  const wings = new Path2D('M15 29h10l3 4.5M49 29H39l-3 4.5');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = MARK.ring;
  ctx.lineWidth = 5.5;
  ctx.stroke(wings);
  ctx.beginPath();
  ctx.arc(32, 29, 3.4, 0, Math.PI * 2);
  ctx.fillStyle = MARK.ring;
  ctx.fill();
  ctx.strokeStyle = MARK.aircraft;
  ctx.lineWidth = 3;
  ctx.stroke(wings);
  ctx.beginPath();
  ctx.arc(32, 29, 2.2, 0, Math.PI * 2);
  ctx.fillStyle = MARK.aircraft;
  ctx.fill();
  ctx.restore();
}

// The widest swing of the price line round its trend, a share of its band's height.
const SWING = 0.15;
// Its bar-to-bar jitter, the same way.
const JITTER = 0.07;

// The same few bytes always give the same line: a trade's picture does not change from one saving to the next.
function seeded(text: string) {
  let state = 2166136261;
  for (const char of text) state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// A display's graticule, faint, and a price line over it, rising for a gain and falling for a loss, its swings those
// of a market: it comes in from nothing on the left, under the figures, and is at its full strength where the mark
// begins (`full`), the ground under it fainter still.
function drawTape(ctx: CanvasRenderingContext2D, box: { x: number; y: number; w: number; h: number }, figures: CardFigures, color: string, full: number) {
  ctx.save();
  ctx.strokeStyle = 'rgba(232, 233, 228, 0.05)';
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 7]);
  for (let i = 1; i < 4; i++) {
    const y = Math.round(box.y + (box.h * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(box.x, y);
    ctx.lineTo(box.x + box.w, y);
    ctx.stroke();
  }
  ctx.restore();

  // A random walk with some momentum, runs and pullbacks as a market makes them, then bent to start at the entry's
  // side and end at the exit's: its last bars are the trade's way.
  const random = seeded(`${figures.symbol} ${figures.closed} ${figures.move}`);
  const count = 64;
  const [from, to] = figures.gain ? [0.84, 0.16] : [0.16, 0.84];
  const walk = [0];
  let momentum = 0;
  for (let i = 1; i < count; i++) {
    momentum = momentum * 0.35 + (random() - 0.5) * 0.1;
    walk.push(walk[i - 1]! + momentum + (random() - 0.5) * 0.09);
  }
  // Its swings round the trend: the same width on every card, none at either end, so that the line leaves from the
  // entry's side and comes in the trade's way.
  const swings = walk.map((value, i) => value - (walk[count - 1]! * i) / (count - 1));
  const widest = Math.max(...swings.map(Math.abs), 1e-6);
  const points = swings.map((swing, i) => {
    const share = i / (count - 1);
    // The bar-to-bar jitter on top, the grain a real tape has.
    const jitter = i === 0 || i === count - 1 ? 0 : (random() - 0.5) * JITTER;
    const level = from + (to - from) * share + ((swing / widest) * SWING + jitter) * Math.sin(Math.PI * share) ** 0.7;
    return { x: box.x + box.w * share, y: box.y + box.h * level };
  });
  // Along the line, from nothing to its full strength where the mark begins; under it, the same, and fading downward.
  const ramp = (alpha: number) => {
    const gradient = ctx.createLinearGradient(box.x, 0, box.x + box.w, 0);
    const hex = Math.round(alpha * 255).toString(16).padStart(2, '0');
    const peak = Math.min(0.98, Math.max(0.1, (full - box.x) / box.w));
    // Eased in, with no step where it starts.
    const tone = (share: number) => Math.round(alpha * share * 255).toString(16).padStart(2, '0');
    gradient.addColorStop(0, `${color}00`);
    gradient.addColorStop(peak * 0.25, `${color}00`);
    gradient.addColorStop(peak * 0.55, `${color}${tone(0.2)}`);
    gradient.addColorStop(peak * 0.8, `${color}${tone(0.65)}`);
    gradient.addColorStop(peak, `${color}${hex}`);
    gradient.addColorStop(1, `${color}${hex}`);
    return gradient;
  };
  const line = new Path2D();
  points.forEach((p, i) => (i === 0 ? line.moveTo(p.x, p.y) : line.lineTo(p.x, p.y)));
  const ground = new Path2D(line);
  ground.lineTo(box.x + box.w, box.y + box.h);
  ground.lineTo(box.x, box.y + box.h);
  ground.closePath();
  const layer = document.createElement('canvas');
  layer.width = ctx.canvas.width;
  layer.height = ctx.canvas.height;
  const under = layer.getContext('2d');
  if (under) {
    under.setTransform(ctx.getTransform());
    under.fillStyle = ramp(0.12);
    under.fill(ground);
    const fade = under.createLinearGradient(0, box.y, 0, box.y + box.h);
    fade.addColorStop(0, 'rgba(0, 0, 0, 1)');
    fade.addColorStop(1, 'rgba(0, 0, 0, 0)');
    under.globalCompositeOperation = 'destination-in';
    under.fillStyle = fade;
    under.fillRect(box.x, box.y, box.w, box.h);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
  }
  ctx.strokeStyle = ramp(0.75);
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke(line);
  // The exit, where the line ends: a lit point in a faint ring.
  const exit = points[count - 1]!;
  ctx.beginPath();
  ctx.arc(exit.x, exit.y, 11, 0, Math.PI * 2);
  ctx.fillStyle = `${color}26`;
  ctx.fill();
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = 12;
  ctx.beginPath();
  ctx.arc(exit.x, exit.y, 5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

// A small engraved label over its readout.
function readout(ctx: CanvasRenderingContext2D, x: number, y: number, label: string, value: string, valueColor: string, size: number) {
  ctx.fillStyle = INK.muted;
  ctx.font = `700 15px ${SANS}`;
  ctx.letterSpacing = '2px';
  ctx.fillText(label.toLocaleUpperCase(), x, y);
  ctx.letterSpacing = '0px';
  ctx.fillStyle = valueColor;
  ctx.font = `700 ${size}px ${SANS}`;
  ctx.fillText(value, x, y + size + 6);
  return Math.max(ctx.measureText(value).width, 0);
}

// The card as a PNG.
export async function drawCard(figures: CardFigures): Promise<Blob | null> {
  // The desk's faces loaded before they are drawn with, where the browser tells (a canvas draws a face not loaded yet in
  // the fallback one).
  const fonts = document.fonts as FontFaceSet | undefined;
  if (fonts) await Promise.all([fonts.load(`700 150px ${SANS}`), fonts.load(`400 24px ${SANS}`), fonts.load(`400 34px ${STENCIL}`)]).catch(() => undefined);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * SCALE;
  canvas.height = HEIGHT * SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(SCALE, SCALE);
  const lamp = figures.gain ? LAMP.green : LAMP.red;
  const sideLamp = figures.side === 'LONG' ? LAMP.green : LAMP.red;

  // The panel, brushed, and the display in its bezel, a screw at each corner.
  const panel = ctx.createLinearGradient(0, 0, 0, HEIGHT);
  panel.addColorStop(0, PANEL.top);
  panel.addColorStop(1, PANEL.bottom);
  ctx.fillStyle = panel;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.014)';
  for (let x = 0; x < WIDTH; x += 3) ctx.fillRect(x, 0, 1, HEIGHT);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 10;
  ctx.beginPath();
  ctx.roundRect(BEZEL.x, BEZEL.y, BEZEL.w, BEZEL.h, BEZEL.radius);
  ctx.fillStyle = PANEL.bezel;
  ctx.fill();
  ctx.restore();
  const glass = { x: BEZEL.x + 18, y: BEZEL.y + 18, w: BEZEL.w - 36, h: BEZEL.h - 36 };
  const screen = ctx.createLinearGradient(glass.x, glass.y, glass.x + glass.w, glass.y + glass.h);
  screen.addColorStop(0, '#1d2327');
  screen.addColorStop(1, '#14181b');
  ctx.beginPath();
  ctx.roundRect(glass.x, glass.y, glass.w, glass.h, 8);
  ctx.fillStyle = screen;
  ctx.fill();
  ctx.strokeStyle = '#0b0d0f';
  ctx.lineWidth = 2;
  ctx.stroke();
  for (const [sx, sy] of [
    [BEZEL.x + 10, BEZEL.y + 10],
    [BEZEL.x + BEZEL.w - 10, BEZEL.y + 10],
    [BEZEL.x + 10, BEZEL.y + BEZEL.h - 10],
    [BEZEL.x + BEZEL.w - 10, BEZEL.y + BEZEL.h - 10],
  ] as const) {
    ctx.beginPath();
    ctx.arc(sx, sy, 4, 0, Math.PI * 2);
    ctx.fillStyle = PANEL.screw;
    ctx.fill();
    ctx.strokeStyle = PANEL.bezel;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(sx - 2.6, sy - 2.6);
    ctx.lineTo(sx + 2.6, sy + 2.6);
    ctx.stroke();
  }

  // The mark and the name, stencilled beside it; the side as a lit annunciator opposite. The mark is the desk's own,
  // its horizon rising whatever the trade.
  drawMark(ctx, LEFT + MARK_RADIUS, 98, MARK_RADIUS);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK.engrave;
  ctx.font = `400 30px ${STENCIL}`;
  ctx.letterSpacing = '1px';
  ctx.fillText('FLIGHT DESK', LEFT + 2 * MARK_RADIUS + 16, 109);
  ctx.letterSpacing = '0px';
  const sideText = (figures.side === 'LONG' ? t('Long') : t('Short')).toLocaleUpperCase();
  ctx.font = `700 18px ${SANS}`;
  ctx.letterSpacing = '3px';
  const lampWidth = ctx.measureText(sideText).width + 40;
  const lampBox = { x: glass.x + glass.w - 40 - lampWidth, y: 76, w: lampWidth, h: 44 };
  const lampFill = ctx.createLinearGradient(0, lampBox.y, 0, lampBox.y + lampBox.h);
  lampFill.addColorStop(0, sideLamp.fill[0]);
  lampFill.addColorStop(1, sideLamp.fill[1]);
  ctx.beginPath();
  ctx.roundRect(lampBox.x, lampBox.y, lampBox.w, lampBox.h, 5);
  ctx.fillStyle = lampFill;
  ctx.fill();
  ctx.strokeStyle = sideLamp.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.save();
  ctx.shadowColor = sideLamp.glow;
  ctx.shadowBlur = 14;
  ctx.fillStyle = sideLamp.ink;
  ctx.textBaseline = 'middle';
  ctx.fillText(sideText, lampBox.x + 20, lampBox.y + lampBox.h / 2 + 1);
  ctx.restore();
  ctx.letterSpacing = '0px';
  // A seam under the header, dark then light.
  ctx.fillStyle = PANEL.seamDark;
  ctx.fillRect(LEFT, 142, glass.x + glass.w - 40 - LEFT, 1);
  ctx.fillStyle = PANEL.seamLight;
  ctx.fillRect(LEFT, 143, glass.x + glass.w - 40 - LEFT, 1);

  // On the right half, the price line from the entry's side to the exit's, coming in from nothing past the figures and
  // ending on the exit, lit.
  const right = glass.x + glass.w - 40;
  const tape = { x: glass.x + glass.w * 0.4, y: 172, w: right - (glass.x + glass.w * 0.4), h: 256 };
  drawTape(ctx, tape, figures, lamp.ink, tape.x + tape.w * 0.4);

  // The stock, then the move, lit.
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK.engrave;
  ctx.font = `700 56px ${SANS}`;
  ctx.fillText(figures.symbol, LEFT, 232);
  ctx.save();
  ctx.shadowColor = lamp.glow;
  ctx.shadowBlur = 30;
  ctx.fillStyle = lamp.ink;
  ctx.font = `700 132px ${SANS}`;
  ctx.fillText(figures.move, LEFT - 4, 384);
  ctx.restore();

  // The readouts in a row across the whole display, under a seam: the R (so many times the risk taken) and the result
  // when shown, the entry and the exit, sharing the width in equal columns.
  ctx.fillStyle = PANEL.seamDark;
  ctx.fillRect(LEFT, 452, right - LEFT, 1);
  ctx.fillStyle = PANEL.seamLight;
  ctx.fillRect(LEFT, 453, right - LEFT, 1);
  const readouts = [
    ...(figures.r ? [{ label: t('Risque'), value: figures.r, color: INK.engrave }] : []),
    ...(figures.amount ? [{ label: t('Résultat'), value: figures.amount, color: lamp.ink }] : []),
    { label: t('Entrée'), value: figures.entry, color: INK.engrave2 },
    { label: t('Sortie'), value: figures.exit, color: INK.engrave2 },
  ];
  const column = (right - LEFT) / readouts.length;
  readouts.forEach((item, i) => readout(ctx, LEFT + i * column, 498, item.label, item.value, item.color, 34));

  // What the move is, and the day it closed.
  ctx.font = `400 15px ${SANS}`;
  ctx.fillStyle = INK.muted;
  ctx.fillText(figures.amount ? t('Variation du cours ; résultat net des frais.') : t('Variation du cours, hors frais.'), LEFT, glass.y + glass.h - 28);
  ctx.textAlign = 'right';
  ctx.fillText(figures.closed, glass.x + glass.w - 40, glass.y + glass.h - 28);
  ctx.textAlign = 'left';

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
