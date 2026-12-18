import { locale, msg, t } from './i18n.ts';

// An Elliott count held to the analyst's reference (hermes/…/references/elliott-wave-rules.md): the rules a count must
// meet, by price and by time, and the guidelines that rate it. A tool draws more than one pattern (five waves are an
// impulse or a diagonal, A-B-C a zigzag or a flat), so a count is checked as each of them and fits the ones whose rules
// all hold. What the turns alone cannot tell (the structure inside each wave, a failure inside a wave) stays the
// analyst's to read.

// A turn of the count: its price, and its place in bars from the first bar (a fraction ahead of the last bar).
export type CountTurn = { value: number; at: number };
type Measured = { turns: readonly CountTurn[]; price: number[]; time: number[]; up: boolean };
type By = 'price' | 'time';

// A bound on the ratio of a wave to another (or to the longer of several), by price or by time.
type Ratio = { wave: number; of: number | readonly number[]; by: By; min?: number; max?: number };
// A rule or a guideline the ratios cannot say: its words, and whether it holds. `grows` marks a rule the last wave can
// still come to meet while it runs.
type Custom = { text: string; holds: (count: Measured) => boolean; grows?: boolean };
type Near = Ratio & { near: readonly number[] };
type Pattern = { name: string; labels: readonly string[]; rules: readonly (Ratio | Custom)[]; guidelines: readonly (Ratio | Near | Custom)[] };

const ratio = (wave: number, of: number | readonly number[], by: By, min?: number, max?: number): Ratio => ({ wave, of, by, min, max });
const near = (wave: number, of: number, by: By, targets: readonly number[]): Near => ({ wave, of, by, near: targets });
// A guideline's ratio is near one of its targets: within a tenth of it.
const NEAR_TOLERANCE = 0.1;
const FIB = { small: 0.382, half: 0.5, golden: 0.618, large: 1.618 } as const;

const TEXT = {
  alternate: msg('les vagues doivent alterner de sens, d’un sommet à un creux'),
  wave3Shortest: msg('la vague 3 est la plus courte des vagues 1, 3 et 5'),
  wave4Overlap: msg('la vague 4 entre dans le territoire de la vague 1'),
  diagonalOverlap: msg('les vagues 2 et 4 ne se chevauchent pas, ni ne s’en approchent à 10 % de la vague 3 près'),
  diagonalLines: msg('les lignes 1-3 et 2-4 ne convergent pas, ou pas dans le même sens'),
  expandingLines: msg('les lignes 1-3 et 2-4 ne s’écartent pas, ou pas dans le même sens'),
  flatTerritory: msg('la vague C ne revient pas dans le territoire de la vague A'),
  triangleConverge: msg('les lignes A-C et B-D ne convergent pas'),
  triangleDiverge: msg('les lignes A-C et B-D ne s’écartent pas'),
  tripleZ: msg('la vague Y dépasse W, et la vague Z fait plus de deux fois W'),
  extension: msg('une des vagues 1, 3 et 5 s’étend (1,618 fois la plus longue des deux autres)'),
  wave5Beyond: msg('la vague 5 dépasse la fin de la vague 3'),
  flatReach: msg('la vague C atteint la fin de la vague A'),
  triangleTime: msg('la vague C est la plus longue en durée'),
} as const;
const BY = { price: msg('en prix'), time: msg('en durée') } as const;
const PATTERNS = {
  impulse: msg('impulsion'),
  diagonal: msg('diagonale contractante'),
  expandingDiagonal: msg('diagonale en expansion'),
  zigzag: msg('zigzag'),
  flat: msg('flat'),
  contracting: msg('triangle contractant'),
  expanding: msg('triangle en expansion'),
  doubleZigzag: msg('double zigzag'),
  doubleThree: msg('double trois'),
  tripleZigzag: msg('triple zigzag'),
  tripleThree: msg('triple trois'),
} as const;

// The slope of the line through two turns, in price per bar.
const slope = (a: CountTurn, b: CountTurn) => (b.value - a.value) / (b.at - a.at || 1);
// Whether the line through a and c and the one through b and d come closer as time goes (b and d on the other side).
function converging(a: CountTurn, c: CountTurn, b: CountTurn, d: CountTurn): boolean {
  const gap = b.value - (a.value + slope(a, c) * (b.at - a.at));
  return Math.sign(gap) * (slope(b, d) - slope(a, c)) < 0;
}
const beyond = (count: Measured, a: number, b: number) => (count.up ? a > b : a < b);
const v = (count: Measured, i: number) => count.turns[i]!.value;

const IMPULSE = ['1', '2', '3', '4', '5'];
const ABC = ['A', 'B', 'C'];
const ABCDE = ['A', 'B', 'C', 'D', 'E'];
const WXY = ['W', 'X', 'Y'];
const WXYXZ = ['W', 'X', 'Y', 'X2', 'Z'];
const wave3NotShortest: Custom = { text: TEXT.wave3Shortest, holds: ({ price: [w1, , w3, , w5] }) => !(w3! < w1! && w3! < w5!) };
// The fifth wave of a triple at most five times any wave before it, by price and by time.
const zAtMostFiveTimes = [0, 1, 2, 3].flatMap((i) => [ratio(4, i, 'price', undefined, 5), ratio(4, i, 'time', undefined, 5)]);

const TOOLS: Record<string, readonly Pattern[]> = {
  elliottImpulse: [
    {
      name: PATTERNS.impulse,
      labels: IMPULSE,
      rules: [
        ratio(1, 0, 'price', 0.2, 1),
        ratio(1, 0, 'time', undefined, 9),
        ratio(2, 1, 'price', 1),
        wave3NotShortest,
        ratio(2, 0, 'price', 1 / 3, 7),
        ratio(2, 0, 'time', undefined, 7),
        { text: TEXT.wave4Overlap, holds: (c) => beyond(c, v(c, 4), v(c, 1)) },
        ratio(3, 1, 'price', 1 / 3, 3),
        ratio(3, 2, 'time', undefined, 2),
        ratio(4, 3, 'price', 0.7),
        ratio(4, 2, 'price', undefined, 6),
        ratio(4, 2, 'time', undefined, 6),
      ],
      guidelines: [
        ratio(1, 0, 'price', 0.3, 0.8),
        near(1, 0, 'price', [FIB.half, FIB.golden]),
        ratio(1, 0, 'time', 0.1),
        ratio(2, 0, 'price', 1.5, 3.5),
        { text: TEXT.extension, holds: ({ price: [w1, , w3, , w5] }) => { const [a, b] = [w1!, w3!, w5!].sort((x, y) => y - x); return a! >= FIB.large * b!; } },
        ratio(3, 2, 'price', 0.2, 0.5),
        near(3, 2, 'price', [FIB.small]),
        ratio(3, 1, 'time', 1, 2.7),
        near(4, 0, 'price', [FIB.golden, 1, FIB.large]),
        { text: TEXT.wave5Beyond, holds: (c) => beyond(c, v(c, 5), v(c, 3)) },
      ],
    },
    {
      name: PATTERNS.diagonal,
      labels: IMPULSE,
      rules: [
        ratio(1, 0, 'price', undefined, 1),
        ratio(2, 1, 'price', 1),
        wave3NotShortest,
        { text: TEXT.diagonalOverlap, holds: (c) => !beyond(c, v(c, 4), v(c, 1) + (c.up ? 1 : -1) * 0.1 * c.price[2]!) },
        ratio(3, 1, 'time', 0.1, 10),
        ratio(4, 3, 'price', 0.8),
        ratio(4, 2, 'price', undefined, 1),
        ratio(4, 3, 'time', 0.1),
        ratio(4, 2, 'time', undefined, 5),
        {
          text: TEXT.diagonalLines,
          holds: ({ turns: [, p1, p2, p3, p4] }) =>
            converging(p1!, p3!, p2!, p4!) && Math.sign(slope(p1!, p3!)) === Math.sign(slope(p2!, p4!)) && slope(p1!, p3!) !== 0,
        },
      ],
      guidelines: [ratio(1, 0, 'price', 0.35), ratio(3, 2, 'price', 0.35), ratio(4, 3, 'price', 1)],
    },
    // The expanding diagonal: the same overlap, the waves 1, 3, 5 each longer than the one before, the lines 1-3 and
    // 2-4 diverging (a count ALAB's analyst refused as « not a diagonal » for its diverging lines, 1 Dec. 2026).
    {
      name: PATTERNS.expandingDiagonal,
      labels: IMPULSE,
      rules: [
        ratio(1, 0, 'price', undefined, 1),
        ratio(2, 1, 'price', 1),
        ratio(2, 0, 'price', 1),
        { text: TEXT.diagonalOverlap, holds: (c) => !beyond(c, v(c, 4), v(c, 1) + (c.up ? 1 : -1) * 0.1 * c.price[2]!) },
        ratio(3, 1, 'time', 0.1, 10),
        ratio(4, 3, 'price', 0.8),
        ratio(4, 2, 'price', 1),
        ratio(4, 3, 'time', 0.1),
        ratio(4, 2, 'time', undefined, 5),
        {
          text: TEXT.expandingLines,
          holds: ({ turns: [, p1, p2, p3, p4] }) =>
            !converging(p1!, p3!, p2!, p4!) && Math.sign(slope(p1!, p3!)) === Math.sign(slope(p2!, p4!)) && slope(p1!, p3!) !== 0,
        },
      ],
      guidelines: [ratio(1, 0, 'price', 0.35), ratio(3, 2, 'price', 0.35), ratio(4, 3, 'price', 1)],
    },
  ],
  elliottCorrection: [
    {
      name: PATTERNS.zigzag,
      labels: ABC,
      rules: [
        ratio(1, 0, 'price', 0.2, 1),
        ratio(1, 0, 'time', undefined, 10),
        ratio(2, 1, 'price', 0.9, 5),
        ratio(2, 0, 'price', undefined, 10),
        ratio(2, 0, 'time', undefined, 10),
        ratio(2, 1, 'time', undefined, 10),
      ],
      guidelines: [
        ratio(1, 0, 'price', 0.3),
        near(1, 0, 'price', [FIB.small, FIB.half, FIB.golden]),
        ratio(1, 0, 'time', FIB.golden, FIB.large),
        near(2, 0, 'price', [FIB.golden, 1, FIB.large]),
      ],
    },
    {
      name: PATTERNS.flat,
      labels: ABC,
      rules: [
        ratio(1, 0, 'price', 0.7, 2),
        ratio(1, 0, 'time', undefined, 10),
        // C reaches back into A's range: it goes past the end of B toward A, at least to A's farther end.
        { text: TEXT.flatTerritory, holds: (c) => Math.min(v(c, 2), v(c, 3)) <= Math.max(v(c, 0), v(c, 1)) && Math.max(v(c, 2), v(c, 3)) >= Math.min(v(c, 0), v(c, 1)), grows: true },
        ratio(2, [0, 1], 'price', undefined, 2),
        ratio(2, 0, 'price', undefined, 3),
        ratio(2, 1, 'price', undefined, 10),
        ratio(2, 0, 'time', undefined, 10),
        ratio(2, 1, 'time', undefined, 10),
      ],
      guidelines: [
        ratio(1, 0, 'price', 0.95, 1.4),
        { text: TEXT.flatReach, holds: (c) => !beyond(c, v(c, 3), v(c, 1)) },
        ratio(2, [0, 1], 'price', undefined, 1.4),
        ratio(1, 0, 'time', FIB.golden, FIB.large),
      ],
    },
  ],
  elliottTriangle: [
    {
      name: PATTERNS.contracting,
      labels: ABCDE,
      rules: [
        ratio(1, 0, 'price', 0.5, 1.05),
        ratio(2, 1, 'price', 0.5, 1),
        ratio(3, 2, 'price', 0.5, 1),
        ratio(4, 3, 'price', 0.25, 1),
        ratio(3, 2, 'time', undefined, 4),
        ratio(4, 2, 'time', undefined, 4),
        { text: TEXT.triangleConverge, holds: ({ turns: [, a, b, c, d] }) => converging(a!, c!, b!, d!) },
      ],
      guidelines: [near(4, 3, 'price', [0.7]), { text: TEXT.triangleTime, holds: ({ time }) => time[2]! >= Math.max(...time) }],
    },
    {
      name: PATTERNS.expanding,
      labels: ABCDE,
      rules: [
        ratio(2, 1, 'price', 1, 2),
        ratio(3, 2, 'price', 1, 2),
        ratio(4, 3, 'price', 1, 2),
        ratio(3, 2, 'time', undefined, 4),
        { text: TEXT.triangleDiverge, holds: ({ turns: [, a, b, c, d] }) => !converging(a!, c!, b!, d!) },
      ],
      guidelines: [],
    },
  ],
  elliottCombo: [
    {
      name: PATTERNS.doubleZigzag,
      labels: WXY,
      rules: [
        ratio(1, 0, 'price', 0.2, 1),
        ratio(1, 0, 'time', undefined, 5),
        ratio(2, 1, 'price', 1, 5),
        ratio(2, 0, 'price', 0.9, 5),
        ratio(2, 0, 'time', undefined, 5),
        ratio(2, 1, 'time', undefined, 5),
      ],
      guidelines: [ratio(1, 0, 'price', 0.3, 0.7), near(1, 0, 'price', [FIB.small, FIB.half, FIB.golden]), ratio(1, 0, 'time', FIB.golden, FIB.large), near(2, 0, 'price', [FIB.golden, 1, FIB.large])],
    },
    {
      name: PATTERNS.doubleThree,
      labels: WXY,
      rules: [
        ratio(1, 0, 'price', 0.7, 1.5),
        ratio(1, 2, 'price', undefined, 1.5),
        ratio(1, 0, 'time', undefined, 10),
        ratio(2, 0, 'price', undefined, 5),
        ratio(2, 1, 'price', undefined, 5),
        ratio(2, 0, 'time', undefined, 5),
        ratio(2, 1, 'time', undefined, 5),
      ],
      guidelines: [ratio(1, 0, 'price', 0.95, 1.4), near(1, 0, 'price', [1.1]), near(2, 0, 'price', [1, FIB.large]), ratio(2, [0, 1], 'price', undefined, 2)],
    },
  ],
  elliottTripleCombo: [
    {
      name: PATTERNS.tripleZigzag,
      labels: WXYXZ,
      rules: [
        ratio(1, 0, 'price', 0.2, 1),
        ratio(1, 0, 'time', undefined, 5),
        ratio(2, 1, 'price', 1, 5),
        ratio(2, 0, 'price', 0.9, 5),
        ratio(3, 2, 'price', 0.2, 1),
        ratio(3, 0, 'time', undefined, 5),
        ratio(4, 3, 'price', 1),
        ...zAtMostFiveTimes,
      ],
      guidelines: [ratio(1, 0, 'price', 0.3, 0.7), ratio(3, 2, 'price', 0.3, 0.7), near(2, 0, 'price', [FIB.golden, 1, FIB.large]), near(4, 2, 'price', [FIB.golden, 1, FIB.large])],
    },
    {
      name: PATTERNS.tripleThree,
      labels: WXYXZ,
      rules: [
        ratio(1, 0, 'price', 0.7, 1.5),
        ratio(1, 2, 'price', undefined, 1.5),
        ratio(1, 0, 'time', undefined, 10),
        ratio(3, 2, 'price', 0.7, 1.5),
        ratio(3, 4, 'price', undefined, 1.5),
        ratio(4, 3, 'price', 1),
        ...zAtMostFiveTimes,
        { text: TEXT.tripleZ, holds: ({ price: [w, , y, , z] }) => !(y! > w! && z! > 2 * w!) },
      ],
      guidelines: [ratio(1, 0, 'price', 0.95, 1.4), ratio(3, 2, 'price', 0.95, 1.4), near(2, 0, 'price', [1, FIB.large]), ratio(4, [2, 3], 'price', undefined, 2)],
    },
  ],
};

const pct = (value: number) => new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1 }).format(value);
const ofIndexes = (of: number | readonly number[]) => (typeof of === 'number' ? [of] : of);
const ratioName = ({ wave, of, by }: Ratio, labels: readonly string[]) => {
  const indexes = ofIndexes(of);
  const base = indexes.length === 1 ? labels[indexes[0]!]! : `max(${indexes.map((i) => labels[i]).join(', ')})`;
  return `${labels[wave]}/${base} ${t(BY[by])}`;
};
const boundText = (min?: number, max?: number) =>
  min !== undefined && max !== undefined
    ? t('entre {min} et {max}', { min: pct(min), max: pct(max) })
    : min !== undefined
      ? t('au moins {min}', { min: pct(min) })
      : t('au plus {max}', { max: pct(max ?? 0) });
const valueOf = (rule: Ratio, count: Measured): number | null => {
  const lengths = rule.by === 'price' ? count.price : count.time;
  const base = Math.max(...ofIndexes(rule.of).map((i) => lengths[i]!));
  return base > 0 ? lengths[rule.wave]! / base : null;
};

export type GuidelineCheck = { guideline: string; value?: string; met: boolean };
export type PatternCheck = { pattern: string; broken: string[]; guidelines: GuidelineCheck[] };

// A count held to every pattern its tool draws. `running`: its last wave is still going, at the last bar, so the
// rules it can still come to meet (a minimum length, a minimum time) are left until it ends; a target ahead of the
// bars is held to them all.
export function checkCount(tool: string, turns: readonly CountTurn[], running = false): { fits: string[]; patterns: PatternCheck[] } {
  const patterns = TOOLS[tool] ?? [];
  const waves = turns.slice(1).map((turn, i) => ({ price: Math.abs(turn.value - turns[i]!.value), time: Math.abs(turn.at - turns[i]!.at) }));
  const count: Measured = { turns, price: waves.map((w) => w.price), time: waves.map((w) => w.time), up: turns.length > 1 && turns[1]!.value > turns[0]!.value };
  const last = waves.length - 1;
  const alternates = turns.slice(1).every((turn, i) => {
    const now = turn.value - turns[i]!.value;
    const before = i > 0 ? turns[i]!.value - turns[i - 1]!.value : -now;
    return now !== 0 && Math.sign(now) !== Math.sign(before);
  });
  const checks = patterns
    .filter((pattern) => pattern.labels.length === waves.length)
    .map((pattern): PatternCheck => {
      if (!alternates) return { pattern: t(pattern.name), broken: [t(TEXT.alternate)], guidelines: [] };
      const broken: string[] = [];
      for (const rule of pattern.rules) {
        if ('text' in rule) {
          if (!(running && rule.grows) && !rule.holds(count)) broken.push(t(rule.text));
          continue;
        }
        const value = valueOf(rule, count);
        if (value === null) continue;
        // While the last wave runs, it can still grow: a minimum on it, or a maximum against it, waits.
        const min = running && rule.wave === last ? undefined : rule.min;
        const max = running && ofIndexes(rule.of).includes(last) ? undefined : rule.max;
        if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
          broken.push(t('{ratio} à {value} : la règle demande {bound}', { ratio: ratioName(rule, pattern.labels), value: pct(value), bound: boundText(rule.min, rule.max) }));
        }
      }
      const guidelines = pattern.guidelines.map((guideline): GuidelineCheck => {
        if ('text' in guideline) return { guideline: t(guideline.text), met: guideline.holds(count) };
        const value = valueOf(guideline, count);
        const name = ratioName(guideline, pattern.labels);
        if ('near' in guideline) {
          return {
            guideline: t('{ratio} près de {targets}', { ratio: name, targets: guideline.near.map(pct).join(', ') }),
            ...(value === null ? {} : { value: pct(value) }),
            met: value !== null && guideline.near.some((target) => Math.abs(value - target) <= NEAR_TOLERANCE * target),
          };
        }
        return {
          guideline: `${name} ${boundText(guideline.min, guideline.max)}`,
          ...(value === null ? {} : { value: pct(value) }),
          met: value !== null && (guideline.min === undefined || value >= guideline.min) && (guideline.max === undefined || value <= guideline.max),
        };
      });
      return { pattern: t(pattern.name), broken, guidelines };
    });
  return { fits: checks.filter((check) => check.broken.length === 0).map((check) => check.pattern), patterns: checks };
}
