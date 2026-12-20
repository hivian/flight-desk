import { z } from 'zod';
import { OrderType, Period, Side, Ticker } from './schemas.ts';

// The desk driven by voice: what Hermes asks the page in conversation with him to do, and what the page is told of the
// turn (the words heard, what he did). The engine checks each command before it is sent; nothing here reaches IBKR:
// an order is only prepared, the trader sends it from the ticket.

// The chart's indicators by the names the page knows them (web/src/chart/indicator-catalog.ts, kept the same by a
// test), with what each is called aloud, for Hermes to match the trader's words.
export const VOICE_INDICATORS = {
  MA: 'moving averages',
  EMA: 'exponential moving averages',
  VWAP: 'session VWAP',
  DWMYO: 'day, week, month and year opens',
  FRACTALS: 'Williams fractals',
  SAR: 'parabolic SAR',
  BOLL: 'Bollinger bands',
  VOLSTOP: 'ATR or ADR stop',
  ADR: 'average daily range %',
  PE: 'P/E ratio',
  FCFY: 'free cash flow yield',
  REVG: 'revenue growth, twelve months',
  REVQ: 'quarter revenue growth, year on year',
  REVQQ: 'revenue growth, quarter on quarter',
  PS: 'P/S ratio',
  GM: 'gross margin',
  FCFM: 'free cash flow margin',
  R40: 'rule of 40',
  OPM: 'operating margin',
  SHARES: 'shares outstanding',
  EVEBITDA: 'EV/EBITDA',
  RS: 'relative strength against an index',
  ATR: 'ATR, average true range',
  FNG: 'crypto Fear & Greed Index',
  RSI: 'RSI',
  MFI: 'money flow index',
  MACD: 'MACD',
  KDJ: 'stochastic KDJ',
  CCI: 'CCI',
  WR: 'Williams %R',
  ROC: 'rate of change',
  AO: 'Awesome Oscillator',
  EWO: 'Elliott Wave Oscillator',
  DONCH: 'Donchian channel',
  DISTHIGH: 'distance to the high',
  DMI: 'DMI and ADX',
  VOL: 'volume',
  VRVP: 'volume profile of the visible range',
  VOLB: 'volume bars',
  RVOL: 'relative volume',
  CMF: 'Chaikin money flow',
  OBV: 'on-balance volume',
} as const;
export type VoiceIndicator = keyof typeof VOICE_INDICATORS;
export const VoiceIndicator = z.enum(Object.keys(VOICE_INDICATORS) as [VoiceIndicator, ...VoiceIndicator[]]);

// The desk's pages, as the page names them (web/src/shell/views.ts).
export const DESK_VIEWS = ['chart', 'trades', 'analysis', 'journal', 'lab', 'limits', 'settings'] as const;

export const DeskCommand = z.discriminatedUnion('kind', [
  // A stock, a unit of time, a page or a watchlist brought to the screen.
  z.object({ kind: z.literal('show'), symbol: Ticker.optional(), period: Period.optional(), view: z.enum(DESK_VIEWS).optional(), watchlist: z.string().optional() }),
  z.object({ kind: z.literal('indicators'), add: z.array(VoiceIndicator), remove: z.array(VoiceIndicator) }),
  // A trade with its stop and target, on the chart and in the ticket, sized by the risk or by the shares named.
  z.object({ kind: z.literal('plan'), symbol: Ticker, side: Side, entry: z.number().positive(), stop: z.number().positive(), target: z.number().positive(), riskPct: z.number().positive().optional(), shares: z.number().positive().optional(), thesis: z.string() }),
  // An order alone, an exit of a position among them.
  z.object({ kind: z.literal('order'), symbol: Ticker, side: Side, orderType: OrderType, price: z.number().positive().nullable(), qty: z.number().positive() }),
  // A working order's new price, left to be applied in the ticket.
  z.object({ kind: z.literal('move'), symbol: Ticker, orderId: z.string(), price: z.number().positive() }),
  // A working order's cancel, asked in the ticket.
  z.object({ kind: z.literal('cancel'), symbol: Ticker, orderId: z.string() }),
]);
export type DeskCommand = z.infer<typeof DeskCommand>;

// What the page talking with Hermes is told while a turn runs; `text` is written in the desk's language.
export const VoiceEvent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('heard'), session: z.string(), text: z.string() }),
  z.object({ kind: z.literal('command'), session: z.string(), command: DeskCommand, text: z.string() }),
  // `open`: the page what was done leads to (a note kept: the journal).
  z.object({ kind: z.literal('done'), session: z.string(), text: z.string(), open: z.enum(['journal']).optional() }),
]);
export type VoiceEvent = z.infer<typeof VoiceEvent>;
