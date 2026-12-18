import type { Bar } from '../../../shared/schemas.ts';

// The rules of a backtest, written as Hermes writes a setup: a small expression language read at a bar's close.
//   close > SMA(200) and SMA(50) > SMA(200) and RSI(14) < 40
//   close crosses_above HIGHEST(20)[1] and RVOL(20) > 1.5 and bench.close > bench.SMA(200)
//   close - 2 * ATR(14)
// Fields: open, high, low, close, volume. Functions: SMA(n[, field]), EMA(n[, field]), RSI(n), ATR(n), ROC(n[, field])
// (percent over n bars), HIGHEST(n[, field]) (high by default), LOWEST(n[, field]) (low by default), RVOL(n) (volume over
// its n-bar average). `[k]` reads k bars back; `bench.` reads the run's benchmark. Every value at a bar uses that bar and
// the ones before it, never one after: the indicators run forward.

const FIELDS = ['open', 'high', 'low', 'close', 'volume'] as const;
type Field = (typeof FIELDS)[number];
const FUNCTIONS = ['SMA', 'EMA', 'RSI', 'ATR', 'ROC', 'HIGHEST', 'LOWEST', 'RVOL'] as const;
type Fn = (typeof FUNCTIONS)[number];
const DEFAULT_FIELD: Record<Fn, Field> = { SMA: 'close', EMA: 'close', RSI: 'close', ATR: 'close', ROC: 'close', HIGHEST: 'high', LOWEST: 'low', RVOL: 'volume' };
const TAKES_FIELD = new Set<Fn>(['SMA', 'EMA', 'ROC', 'HIGHEST', 'LOWEST']);
const MAX_PERIOD = 300;
const MAX_BACK = 60;
const COMPARISONS = ['>=', '<=', '>', '<', 'crosses_above', 'crosses_below'] as const;
type Comparison = (typeof COMPARISONS)[number];

type Series = { bench: boolean; fn: Fn | null; field: Field; period: number; back: number };
export type Expr =
  | { k: 'num'; v: number }
  | { k: 'series'; s: Series }
  | { k: 'neg'; a: Expr }
  | { k: 'arith'; op: '+' | '-' | '*' | '/'; a: Expr; b: Expr }
  | { k: 'cmp'; op: Comparison; a: Expr; b: Expr }
  | { k: 'logic'; op: 'and' | 'or'; a: Expr; b: Expr }
  | { k: 'not'; a: Expr };

const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(>=|<=|[-+*/()<>,.[\]]))/y;

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (!match || match[0].trim() === '') {
      if (text.slice(at).trim() === '') break;
      throw new Error(`Caractère inattendu à la position ${at + 1} : « ${text.slice(at, at + 10).trim()} ».`);
    }
    tokens.push(match[1] ?? match[2] ?? match[3]!);
  }
  return tokens;
}

// Parses an expression; throws a message Hermes can act on.
export function parseExpr(text: string): Expr {
  const tokens = tokenize(text);
  let i = 0;
  const peek = () => tokens[i];
  const lower = () => tokens[i]?.toLowerCase();
  const take = (expected?: string) => {
    const token = tokens[i];
    if (token === undefined || (expected !== undefined && token !== expected)) throw new Error(`« ${expected ?? 'une valeur'} » attendu${token === undefined ? ' en fin d’expression' : ` au lieu de « ${token} »`}.`);
    i++;
    return token;
  };
  const integer = (what: string, max: number) => {
    const token = take();
    const n = Number(token);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${what} : un entier de 1 à ${max}, pas « ${token} ».`);
    return n;
  };

  function or(): Expr {
    let a = and();
    while (lower() === 'or') {
      i++;
      a = { k: 'logic', op: 'or', a, b: and() };
    }
    return a;
  }
  function and(): Expr {
    let a = not();
    while (lower() === 'and') {
      i++;
      a = { k: 'logic', op: 'and', a, b: not() };
    }
    return a;
  }
  function not(): Expr {
    if (lower() === 'not') {
      i++;
      return { k: 'not', a: not() };
    }
    return comparison();
  }
  function comparison(): Expr {
    const a = sum();
    const op = lower();
    if (op && (COMPARISONS as readonly string[]).includes(op)) {
      i++;
      return { k: 'cmp', op: op as Comparison, a, b: sum() };
    }
    return a;
  }
  function sum(): Expr {
    let a = product();
    while (peek() === '+' || peek() === '-') a = { k: 'arith', op: take() as '+' | '-', a, b: product() };
    return a;
  }
  function product(): Expr {
    let a = unary();
    while (peek() === '*' || peek() === '/') a = { k: 'arith', op: take() as '*' | '/', a, b: unary() };
    return a;
  }
  function unary(): Expr {
    if (peek() === '-') {
      i++;
      return { k: 'neg', a: unary() };
    }
    return atom();
  }
  function atom(): Expr {
    const token = peek();
    if (token === undefined) throw new Error('Expression incomplète.');
    if (token === '(') {
      i++;
      const inner = or();
      take(')');
      return inner;
    }
    if (/^\d/.test(token)) {
      i++;
      return { k: 'num', v: Number(token) };
    }
    let bench = false;
    if (token.toLowerCase() === 'bench') {
      i++;
      take('.');
      bench = true;
    }
    const name = take();
    let series: Series;
    if ((FIELDS as readonly string[]).includes(name.toLowerCase())) {
      series = { bench, fn: null, field: name.toLowerCase() as Field, period: 0, back: 0 };
    } else if ((FUNCTIONS as readonly string[]).includes(name.toUpperCase())) {
      const fn = name.toUpperCase() as Fn;
      take('(');
      const period = integer(`La période de ${fn}`, MAX_PERIOD);
      let field = DEFAULT_FIELD[fn];
      if (peek() === ',') {
        if (!TAKES_FIELD.has(fn)) throw new Error(`${fn} ne prend que sa période.`);
        i++;
        const given = take().toLowerCase();
        if (!(FIELDS as readonly string[]).includes(given)) throw new Error(`Champ inconnu « ${given} » : ${FIELDS.join(', ')}.`);
        field = given as Field;
      }
      take(')');
      series = { bench, fn, field, period, back: 0 };
    } else {
      throw new Error(`Nom inconnu « ${name} ». Champs : ${FIELDS.join(', ')} ; fonctions : ${FUNCTIONS.join(', ')} ; et, ou, non : and, or, not.`);
    }
    if (peek() === '[') {
      i++;
      series = { ...series, back: integer('Le décalage entre crochets', MAX_BACK) };
      take(']');
    }
    return { k: 'series', s: series };
  }

  const expr = or();
  if (i < tokens.length) throw new Error(`Suite inattendue : « ${tokens.slice(i).join(' ')} ».`);
  return expr;
}

// Whether an expression gives a condition (true or false) or a number.
export function kindOf(expr: Expr): 'bool' | 'num' {
  switch (expr.k) {
    case 'cmp':
    case 'logic':
    case 'not':
      return 'bool';
    default:
      return 'num';
  }
}

// Checks that the parts fit: numbers compared and computed, conditions joined. Throws on a mix.
export function checkKinds(expr: Expr): void {
  const need = (e: Expr, kind: 'bool' | 'num') => {
    checkKinds(e);
    if (kindOf(e) !== kind) throw new Error(kind === 'bool' ? 'and, or et not joignent des conditions, pas des nombres.' : 'Une comparaison ou un calcul porte sur des nombres, pas sur des conditions.');
  };
  switch (expr.k) {
    case 'neg':
      return need(expr.a, 'num');
    case 'arith':
    case 'cmp':
      need(expr.a, 'num');
      return need(expr.b, 'num');
    case 'logic':
      need(expr.a, 'bool');
      return need(expr.b, 'bool');
    case 'not':
      return need(expr.a, 'bool');
    default:
  }
}

type Line = (number | null)[];

function sma(values: readonly number[], n: number): Line {
  const out: Line = [];
  let total = 0;
  for (let i = 0; i < values.length; i++) {
    total += values[i]!;
    if (i >= n) total -= values[i - n]!;
    out.push(i >= n - 1 ? total / n : null);
  }
  return out;
}

function ema(values: readonly number[], n: number): Line {
  const out: Line = [];
  const k = 2 / (n + 1);
  let previous: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < n - 1) out.push(null);
    else if (previous === null) previous = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
    else previous = values[i]! * k + previous * (1 - k);
    if (i >= n - 1) out.push(previous);
  }
  return out;
}

// Wilder's smoothing, as RSI and ATR use it: the first value an average of n, then (previous × (n − 1) + value) / n.
function wilder(values: readonly number[], n: number, first: number): Line {
  const out: Line = [];
  let previous: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < first + n - 1) {
      out.push(null);
      continue;
    }
    previous = previous === null ? values.slice(first, first + n).reduce((a, b) => a + b, 0) / n : (previous * (n - 1) + values[i]!) / n;
    out.push(previous);
  }
  return out;
}

function rsi(closes: readonly number[], n: number): Line {
  const gains = closes.map((c, i) => (i === 0 ? 0 : Math.max(0, c - closes[i - 1]!)));
  const losses = closes.map((c, i) => (i === 0 ? 0 : Math.max(0, closes[i - 1]! - c)));
  const up = wilder(gains, n, 1);
  const down = wilder(losses, n, 1);
  return up.map((u, i) => (u === null || down[i] === null ? null : down[i] === 0 ? 100 : 100 - 100 / (1 + u / down[i]!)));
}

function atr(bars: readonly Bar[], n: number): Line {
  const ranges = bars.map((bar, i) => (i === 0 ? bar.high - bar.low : Math.max(bar.high - bar.low, Math.abs(bar.high - bars[i - 1]!.close), Math.abs(bar.low - bars[i - 1]!.close))));
  return wilder(ranges, n, 0);
}

function extreme(values: readonly number[], n: number, pick: (a: number, b: number) => number): Line {
  return values.map((_, i) => (i < n - 1 ? null : values.slice(i - n + 1, i + 1).reduce((a, b) => pick(a, b))));
}

function lineOf(bars: readonly Bar[], s: Series): Line {
  const field = bars.map((bar) => bar[s.field]);
  switch (s.fn) {
    case null:
      return field;
    case 'SMA':
      return sma(field, s.period);
    case 'EMA':
      return ema(field, s.period);
    case 'RSI':
      return rsi(field, s.period);
    case 'ATR':
      return atr(bars, s.period);
    case 'ROC':
      return field.map((v, i) => (i < s.period || !(field[i - s.period]! > 0) ? null : (v / field[i - s.period]! - 1) * 100));
    case 'HIGHEST':
      return extreme(field, s.period, Math.max);
    case 'LOWEST':
      return extreme(field, s.period, Math.min);
    case 'RVOL': {
      const average = sma(field, s.period);
      return field.map((v, i) => (average[i] ? v / average[i]! : null));
    }
  }
}

// A stock's bars with its benchmark's, read by expressions at any of its bars; each line computed once.
export function evaluator(bars: readonly Bar[], benchmark: readonly Bar[]) {
  const benchIndex = new Map(benchmark.map((bar, i) => [bar.time, i]));
  // The benchmark's bar at each of the stock's: the same session.
  const aligned = bars.map((bar) => benchIndex.get(bar.time) ?? null);
  const lines = new Map<string, Line>();
  const line = (s: Series): Line => {
    const key = `${s.bench}:${s.fn}:${s.field}:${s.period}`;
    let found = lines.get(key);
    if (!found) {
      found = lineOf(s.bench ? benchmark : bars, s);
      lines.set(key, found);
    }
    return found;
  };
  const value = (expr: Expr, at: number): number | boolean | null => {
    switch (expr.k) {
      case 'num':
        return expr.v;
      case 'series': {
        const index = at - expr.s.back;
        if (index < 0) return null;
        const where = expr.s.bench ? aligned[index] : index;
        return where === null || where === undefined ? null : (line(expr.s)[where] ?? null);
      }
      case 'neg': {
        const a = value(expr.a, at);
        return typeof a === 'number' ? -a : null;
      }
      case 'arith': {
        const a = value(expr.a, at);
        const b = value(expr.b, at);
        if (typeof a !== 'number' || typeof b !== 'number') return null;
        if (expr.op === '/') return b === 0 ? null : a / b;
        return expr.op === '+' ? a + b : expr.op === '-' ? a - b : a * b;
      }
      case 'cmp': {
        const compare = (i: number, op: '>' | '<' | '>=' | '<='): boolean => {
          const a = value(expr.a, i);
          const b = value(expr.b, i);
          if (typeof a !== 'number' || typeof b !== 'number') return false;
          return op === '>' ? a > b : op === '<' ? a < b : op === '>=' ? a >= b : a <= b;
        };
        if (expr.op === 'crosses_above') return at > 0 && compare(at, '>') && compare(at - 1, '<=');
        if (expr.op === 'crosses_below') return at > 0 && compare(at, '<') && compare(at - 1, '>=');
        return compare(at, expr.op);
      }
      case 'logic': {
        const a = value(expr.a, at) === true;
        if (expr.op === 'and' && !a) return false;
        if (expr.op === 'or' && a) return true;
        return value(expr.b, at) === true;
      }
      case 'not':
        return value(expr.a, at) !== true;
    }
  };
  return {
    condition: (expr: Expr, at: number): boolean => value(expr, at) === true,
    number: (expr: Expr, at: number): number | null => {
      const v = value(expr, at);
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    },
  };
}
