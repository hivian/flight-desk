import type { Chart } from 'klinecharts';
import type { Tokens } from '../tokens.ts';

// The chart as an image, as TradingView's camera gives it: the panes with their drawings and indicators, on the
// theme's background, under a band naming the stock, the period and the time it was taken.
const BAND_PX = 30;
const PAD_PX = 12;
const CAPTION_SCALE = 1.15;
export type Snapshot = { take: () => Promise<Blob | null>; name: () => string };

const loaded = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The chart picture cannot be read.'));
    image.src = url;
  });

export async function chartSnapshot(chart: Chart, tokens: Tokens, caption: string, cssWidth: number): Promise<Blob | null> {
  const image = await loaded(chart.getConvertPictureUrl(true, 'png', tokens.night));
  // The image is in the screen's pixels: the band follows the same ratio.
  const ratio = cssWidth > 0 ? image.width / cssWidth : 1;
  const band = Math.round(BAND_PX * ratio);
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height + band;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = tokens.night;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, band);
  ctx.fillStyle = tokens.ink;
  ctx.font = `bold ${Math.round(tokens.fontSize * CAPTION_SCALE * ratio)}px ${tokens.font}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(caption, PAD_PX * ratio, band / 2);
  ctx.fillStyle = tokens.rule;
  ctx.fillRect(0, band - Math.max(1, Math.round(ratio)), canvas.width, Math.max(1, Math.round(ratio)));
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

const pad = (n: number) => String(n).padStart(2, '0');
// AIR_15m_2026-11-14_18-05.png, in the trader's own time: the stock, the period, the moment.
export function snapshotName(symbol: string, period: string, at: Date = new Date()): string {
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${symbol.replace(/[^A-Za-z0-9.!-]/g, '_')}_${period}_${day}_${pad(at.getHours())}-${pad(at.getMinutes())}.png`;
}

export function downloadImage(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Into the clipboard, as a picture to paste in a message or a document.
export const copyImage = (blob: Blob) => navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
