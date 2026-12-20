// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TradeSummary } from '../../../shared/schemas.ts';
import { cardFigures, cardName, drawCard, type CardFigures } from './trade-card.ts';

const HOUR = 3_600_000;
const opened = Date.UTC(2026, 10, 20, 15);
const trade = (patch: Partial<TradeSummary> = {}): TradeSummary => ({
  id: 't1',
  symbol: 'ANT',
  currency: 'USD',
  side: 'LONG',
  openedAt: opened,
  closedAt: opened + 5 * HOUR,
  qty: 40,
  entryPrice: 89.31,
  exitPrice: 99.52,
  pnl: 351.2,
  commissions: 2,
  r: 5.77,
  decision: null,
  review: null,
  setup: null,
  mistakes: [],
  ...patch,
});
const all = { amount: true, r: true };

describe('the trade picture', () => {
  it("shows the price's move the trade's way, the result and the R only when asked", () => {
    const shown = cardFigures(trade(), 'EUR', all)!;
    expect(shown).toMatchObject({ symbol: 'ANT', side: 'LONG', gain: true, entry: '89,31', exit: '99,52' });
    expect(shown).not.toHaveProperty('duration');
    expect(shown.move.replace(/\s/g, ' ')).toBe('+11,43 %');
    // In the desk's money format: whole units.
    expect(shown.amount!.replace(/\s/g, ' ')).toBe('+351 €');
    expect(shown.r).toBe('+5,8 R');
    expect(cardFigures(trade(), 'EUR', { amount: false, r: false })).toMatchObject({ amount: null, r: null });
    // A short that rose lost: the move is said against it.
    const short = cardFigures(trade({ side: 'SHORT', entryPrice: 100, exitPrice: 104, pnl: -160, r: -1 }), 'EUR', { amount: false, r: true })!;
    expect(short.gain).toBe(false);
    expect(short.move.replace(/\s/g, ' ')).toBe('-4 %');
  });

  it('makes none for a trade still open or without its entry, and names the file after the stock, the side and the day', () => {
    expect(cardFigures(trade({ closedAt: null, exitPrice: null, pnl: null }), 'EUR', all)).toBeNull();
    expect(cardFigures(trade({ entryPrice: null }), 'EUR', all)).toBeNull();
    expect(cardName(trade())).toMatch(/^ANT_long_2026-11-2\d\.png$/);
  });

  it('makes none without an exit price, or with an entry at zero or below: no move can be measured', () => {
    expect(cardFigures(trade({ exitPrice: null }), 'EUR', all)).toBeNull();
    expect(cardFigures(trade({ entryPrice: 0 }), 'EUR', all)).toBeNull();
    expect(cardFigures(trade({ entryPrice: -1 }), 'EUR', all)).toBeNull();
  });

  it('leaves the result or the R out when the trade has none, even when asked', () => {
    expect(cardFigures(trade({ pnl: null, r: null }), 'EUR', all)).toMatchObject({ amount: null, r: null });
  });

  it('counts a flat exit as a gain, and a short that fell as one', () => {
    const flat = cardFigures(trade({ exitPrice: 89.31 }), 'EUR', all)!;
    expect(flat.gain).toBe(true);
    expect(flat.move.replace(/\s/g, ' ')).toBe('0 %');
    const short = cardFigures(trade({ side: 'SHORT', entryPrice: 100, exitPrice: 90 }), 'USD', all)!;
    expect(short.gain).toBe(true);
    expect(short.move.replace(/\s/g, ' ')).toBe('+10 %');
  });

  it("writes the result in the account's currency and the day in words", () => {
    const shown = cardFigures(trade(), 'USD', all)!;
    expect(shown.amount!.replace(/\s/g, ' ')).toBe('+351 $US');
    expect(shown.closed).toBe('20 novembre 2026');
    // A loss under half a unit rounds to zero, and zero bears no sign.
    expect(cardFigures(trade({ pnl: -0.4 }), 'EUR', all)!.amount!.replace(/\s/g, ' ')).toBe('0 €');
  });

  it('names a short, a trade still open after its opening day, and keeps only safe characters of the symbol', () => {
    expect(cardName(trade({ side: 'SHORT' }))).toBe('ANT_short_2026-11-20.png');
    expect(cardName(trade({ closedAt: null, openedAt: Date.UTC(2026, 0, 5) }))).toBe('ANT_long_2026-01-05.png');
    expect(cardName(trade({ symbol: 'BRK B' }))).toBe('BRK_B_long_2026-11-20.png');
    expect(cardName(trade({ symbol: 'BRK.B' }))).toBe('BRK.B_long_2026-11-20.png');
    expect(cardName(trade({ symbol: 'A/B€' }))).toBe('A_B__long_2026-11-20.png');
  });
});

// A canvas context that keeps every call and every property set, in order, in place of jsdom's missing one.
type Call = { name: string; args: unknown[] };
function fakeContext(canvas: HTMLCanvasElement, calls: Call[]) {
  const gradient = () => ({ addColorStop: () => undefined });
  const state: Record<string, unknown> = { canvas };
  return new Proxy(state, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === 'measureText') return (text: string) => ({ width: text.length * 10 });
      if (key === 'createLinearGradient') return gradient;
      if (key === 'getTransform') return () => ({});
      return (...args: unknown[]) => void calls.push({ name: key, args });
    },
    set(target, key: string, value: unknown) {
      target[key] = value;
      calls.push({ name: `set ${key}`, args: [value] });
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

class FakePath2D {
  points: [number, number][] = [];
  constructor(source?: string | FakePath2D) {
    if (source instanceof FakePath2D) this.points = [...source.points];
  }
  moveTo(x: number, y: number) {
    this.points.push([x, y]);
  }
  lineTo(x: number, y: number) {
    this.points.push([x, y]);
  }
  closePath() {}
}

const figures = (patch: Partial<CardFigures> = {}): CardFigures => ({
  symbol: 'ANT', side: 'LONG', gain: true, move: '+11,43 %', amount: '+351 €', r: '+5,8 R', entry: '89,31', exit: '99,52', closed: '20 novembre 2026', ...patch,
});
const texts = (calls: Call[]) => calls.filter((c) => c.name === 'fillText').map((c) => c.args[0] as string);
// The colour the text was lit in: the last fillStyle set before it was written.
const inkOf = (calls: Call[], text: string) => {
  const at = calls.findIndex((c) => c.name === 'fillText' && c.args[0] === text);
  return calls.slice(0, at).reverse().find((c) => c.name === 'set fillStyle')!.args[0];
};
const xOf = (calls: Call[], text: string) => calls.find((c) => c.name === 'fillText' && c.args[0] === text)!.args[1];
const GREEN = '#4fd889';
const RED = '#ff8a80';

describe('drawCard', () => {
  const calls: Call[] = [];
  let contexts = 0;
  const drawn: HTMLCanvasElement[] = [];
  const stub = (context: (canvas: HTMLCanvasElement) => CanvasRenderingContext2D | null) => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      contexts += 1;
      return context(this) as never;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback, type?: string) {
      drawn.push(this);
      callback(new Blob(['png'], { type }));
    });
    vi.stubGlobal('Path2D', FakePath2D);
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    calls.length = 0;
    drawn.length = 0;
    contexts = 0;
  });

  it('draws the card twice as fine as it shows and hands it back as a PNG', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    const blob = await drawCard(figures());
    expect(blob?.type).toBe('image/png');
    expect(drawn[0]).toMatchObject({ width: 2400, height: 1350 });
    expect(calls[0]).toEqual({ name: 'scale', args: [2, 2] });
    // The tape's ground is laid on a second canvas, then the card's own.
    expect(contexts).toBe(2);
  });

  it('gives nothing when the browser has no 2D context', async () => {
    stub(() => null);
    expect(await drawCard(figures())).toBeNull();
    expect(drawn).toHaveLength(0);
  });

  it('writes the name, the side, the stock, the move, every readout and the day', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures());
    expect(texts(calls)).toEqual(['FLIGHT DESK', 'LONG', 'ANT', '+11,43 %', 'RISQUE', '+5,8 R', 'RÉSULTAT', '+351 €', 'ENTRÉE', '89,31', 'SORTIE', '99,52', 'Variation du cours ; résultat net des frais.', '20 novembre 2026']);
  });

  it('leaves out the R and the result not shown, and says the move is before fees', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures({ amount: null, r: null }));
    const written = texts(calls);
    expect(written).not.toContain('RISQUE');
    expect(written).not.toContain('RÉSULTAT');
    expect(written).toContain('Variation du cours, hors frais.');
    expect(written).not.toContain('Variation du cours ; résultat net des frais.');
  });

  it('shares the width between the readouts in equal columns, however many there are', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures());
    // Four readouts over 1 030 px from x = 84: the entry is third.
    expect(xOf(calls, 'ENTRÉE')).toBe(84 + 2 * 257.5);
    expect(xOf(calls, 'SORTIE')).toBe(84 + 3 * 257.5);
    calls.length = 0;
    await drawCard(figures({ amount: null, r: null }));
    expect(xOf(calls, 'ENTRÉE')).toBe(84);
    expect(xOf(calls, 'SORTIE')).toBe(84 + 515);
    calls.length = 0;
    await drawCard(figures({ amount: null }));
    expect(xOf(calls, 'RISQUE')).toBe(84);
    expect(xOf(calls, 'ENTRÉE')).toBe(84 + 1030 / 3);
  });

  it('lights a gain green and a loss red, the result with the move', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures());
    expect(inkOf(calls, '+11,43 %')).toBe(GREEN);
    expect(inkOf(calls, '+351 €')).toBe(GREEN);
    calls.length = 0;
    await drawCard(figures({ gain: false, move: '-4 %', amount: '-160 €' }));
    expect(inkOf(calls, '-4 %')).toBe(RED);
    expect(inkOf(calls, '-160 €')).toBe(RED);
  });

  it("lights the side's lamp by the side alone: a short that gained is red on the lamp, green on the move", async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures({ side: 'SHORT', gain: true }));
    expect(inkOf(calls, 'SHORT')).toBe(RED);
    expect(inkOf(calls, '+11,43 %')).toBe(GREEN);
    calls.length = 0;
    await drawCard(figures({ side: 'LONG', gain: false, move: '-4 %' }));
    expect(inkOf(calls, 'LONG')).toBe(GREEN);
    expect(inkOf(calls, '-4 %')).toBe(RED);
  });

  it('keeps the entry and the exit in the engraved ink, not the lamp’s', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures());
    expect(inkOf(calls, '89,31')).toBe('#b9bfbf');
    expect(inkOf(calls, '99,52')).toBe('#b9bfbf');
    expect(inkOf(calls, '+5,8 R')).toBe('#e8e9e4');
  });

  it('writes the day right-aligned at the display’s edge, then goes back to the left', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures());
    const aligns = calls.filter((c) => c.name === 'set textAlign').map((c) => c.args[0]);
    expect(aligns).toEqual(['right', 'left']);
    expect(xOf(calls, '20 novembre 2026')).toBe(46 + 1108 - 40);
  });

  it('draws the price line on the card alone when the tape’s own layer has no context', async () => {
    stub((canvas) => (contexts === 1 ? fakeContext(canvas, calls) : null));
    expect(await drawCard(figures())).not.toBeNull();
    expect(calls.some((c) => c.name === 'drawImage')).toBe(false);
    expect(calls.filter((c) => c.name === 'stroke').length).toBeGreaterThan(0);
  });

  it('lays the tape’s ground on its own layer and draws it under the line', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures());
    const drawImage = calls.find((c) => c.name === 'drawImage');
    expect(drawImage?.args[0]).toBeInstanceOf(HTMLCanvasElement);
    expect(calls.some((c) => c.name === 'set globalCompositeOperation' && c.args[0] === 'destination-in')).toBe(true);
  });

  it('waits for the desk’s faces where the browser loads them, and draws anyway when they fail', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    const load = vi.fn().mockResolvedValue([]);
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });
    try {
      expect(await drawCard(figures())).not.toBeNull();
      expect(load).toHaveBeenCalledTimes(3);
      expect(load.mock.calls.map((c) => c[0])).toEqual(['700 150px "Atkinson Hyperlegible", ui-sans-serif, system-ui, sans-serif', '400 24px "Atkinson Hyperlegible", ui-sans-serif, system-ui, sans-serif', '400 34px "Saira Stencil One", "Arial Narrow", sans-serif']);
      load.mockRejectedValue(new Error('no face'));
      expect(await drawCard(figures())).not.toBeNull();
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('draws the same line for the same trade: the tape is seeded by the stock, the day and the move', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    // The price line: the only path stroked with 64 points.
    const line = () => calls.filter((c) => c.name === 'stroke').map((c) => c.args[0]).find((p): p is FakePath2D => p instanceof FakePath2D && p.points.length === 64)!.points;
    await drawCard(figures());
    const first = line();
    calls.length = 0;
    await drawCard(figures());
    expect(line()).toEqual(first);
    calls.length = 0;
    await drawCard(figures({ symbol: 'AIR' }));
    const other = line();
    expect(other).not.toEqual(first);
    // Both leave from the entry's side and come in on the exit: only the swings between differ.
    expect(other[0]).toEqual(first[0]);
    expect(other[63]).toEqual(first[63]);
  });

  it('ends the tape on the exit, at the top of its band for a gain and at the bottom for a loss', async () => {
    stub((canvas) => fakeContext(canvas, calls));
    await drawCard(figures());
    const exitY = () => calls.filter((c) => c.name === 'arc').at(-1)!.args[1] as number;
    // The band runs from y = 172 over 256 px: a gain ends near its top (16 %), a loss near its bottom (84 %).
    expect(exitY()).toBeCloseTo(172 + 256 * 0.16, 5);
    calls.length = 0;
    await drawCard(figures({ gain: false }));
    expect(exitY()).toBeCloseTo(172 + 256 * 0.84, 5);
  });
});
