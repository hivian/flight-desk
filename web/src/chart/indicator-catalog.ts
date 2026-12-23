import { z } from 'zod';
import { locale, msg, translated } from '../../../shared/i18n.ts';
import type { ColorToken, Tokens } from '../tokens.ts';
import { VOLUME_PALETTE, VOLUME_SLOTS } from '../../../shared/volume-classes.ts';
import { DEFAULT_BENCHMARK } from '../../../shared/indicator-values.ts';
import type { AnalysisIndicator, DrawingDash } from '../../../shared/schemas.ts';

// In the order lines take them: yellow comes last, the interface's own colours (the plan's cyan, ink) stay off the chart.
export const SERIES_COLORS = ['series-1', 'series-4', 'series-3', 'series-5', 'series-2', 'series-6', 'ink-2'] as const satisfies readonly ColorToken[];
// The colours that follow the theme: the series the trader picks from, the volume bars' greys, the levels' grey, the
// volume profile's and the period opens' own.
const THEMED_COLORS = [...SERIES_COLORS, 'volume-up', 'volume-down', 'level', 'profile', 'profile-poc', 'open-week', 'open-month'] as const satisfies readonly ColorToken[];
export type ThemedColor = (typeof THEMED_COLORS)[number];
// A validated hue of the theme, or one the trader picked freely.
export type ColorChoice = ThemedColor | `#${string}`;
// A colour as stored: a theme's colour by name, or any other in hex.
export const ColorChoiceSchema = z.union([z.enum(THEMED_COLORS), z.custom<`#${string}`>((v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v))]);
const isThemedColor = (color: string): color is ThemedColor => (THEMED_COLORS as readonly string[]).includes(color);
export const resolveColor = (t: Tokens, color: ColorChoice | undefined) => (color === undefined ? t['ink-2'] : isThemedColor(color) ? t[color] : color);

// The indicators' design system: a colour per role, the same in every indicator, so a colour reads the same everywhere.
// An oscillator's own line, and the Bollinger bands, in the ECAM's white; a signal or average, and the middle band, in
// copper; a third line, fractal lows and the volume's average in teal; a reference price (VWAP) in sky blue; up and
// down movement (DMI) in teal and sky blue; levels in the levels' grey.
// Yellow is left to the trader's own choice.
const ROLE = {
  main: 'series-5',
  signal: 'series-1',
  third: 'series-4',
  band: 'series-4',
  reference: 'series-3',
  up: 'series-4',
  down: 'series-3',
} as const satisfies Record<string, ColorToken>;
// The zero line of an oscillator that swings around it (MACD, ROC, AO), dashed like the other levels.
const ZERO = { labels: [msg('Zéro')], defaults: [0], min: -1_000_000, max: 1_000_000 };
// A moving average's colour by its horizon, in bars: short in copper, medium in teal, long in sky blue, very long in white.
const HORIZONS: { upTo: number; color: ThemedColor }[] = [
  { upTo: 21, color: 'series-1' },
  { upTo: 60, color: 'series-4' },
  { upTo: 120, color: 'series-3' },
  { upTo: Number.POSITIVE_INFINITY, color: 'series-5' },
];
const horizonColor = (period: number): ThemedColor => HORIZONS.find((h) => period <= h.upTo)!.color;

export const CATEGORIES = translated({ trend: msg('Tendance'), momentum: msg('Momentum'), volatility: msg('Volatilité'), volume: msg('Volume'), sentiment: msg('Sentiment'), fundamentals: msg('Fondamentaux') } as const);
export type Category = keyof typeof CATEGORIES;

// choices: a setting picked among names, kept as the index of the one chosen.
export type Param = { label: string; min: number; max: number; step: number; choices?: readonly string[] };
const period = (label = msg('Période'), max = 500): Param => ({ label, min: 1, max, step: 1 });

type Entry = {
  label: string;
  // Name in the chart legend.
  short: string;
  description: string;
  category: Category;
  pane: 'price' | 'own';
  // Fixed parameters, or a list of periods (one line each) the trader can lengthen.
  params: readonly Param[] | { periods: number };
  defaults: readonly number[];
  // Colourable lines, in klinecharts' figure order; null when the lines follow the periods.
  lines: readonly string[] | null;
  colors?: readonly ColorChoice[];
  // Moving averages: each period's colour follows its horizon rather than its rank.
  colorBy?: 'horizon';
  // Points rather than lines (SAR), or bars: no line width to set.
  dots?: boolean;
  // A histogram in the inks of its sign (gain, loss), not the volume bars' greys.
  signBars?: true;
  // Lines off until the trader ticks them in the settings: offered, not imposed.
  hiddenByDefault?: readonly number[];
  bars?: boolean;
  // Named horizontal levels (the RSI's overbought, middle and oversold), each shown or hidden, valued and coloured.
  levels?: { labels: readonly string[]; defaults: readonly number[]; min: number; max: number };
  // Drawn by the desk itself rather than by klinecharts, the hook leaving these to the indicator's own code: its levels
  // and zone, a companion on the price pane, a legend of its own, what a double click on it hits.
  ownLevels?: true;
  // Decimals of its values in the legend; klinecharts' default otherwise.
  precision?: number;
  // Counted in thousands, millions or billions on its scale (K, M, B).
  bigNumbers?: true;
  companion?: 'candles';
  // Read against another stock the trader picks (an index, a sector), `DEFAULT_BENCHMARK` until then.
  benchmark?: true;
  legend?: 'volume-bars';
  hitTest?: 'volume-profile';
};

export const CATALOG = translated({
  MA: {
    label: msg('Moyennes mobiles'),
    short: msg('MM'),
    description: msg('Moyenne des clôtures sur N bougies : la tendance et ses supports dynamiques.'),
    category: 'trend',
    pane: 'price',
    params: { periods: 5 },
    defaults: [20, 50],
    lines: null,
    // Each period in the colour of its horizon: short, medium, long, very long.
    colorBy: 'horizon',
  },
  EMA: {
    label: msg('Moyennes mobiles exponentielles'),
    short: msg('MME'),
    description: msg('Moyenne qui pèse davantage les dernières bougies : elle réagit plus vite que la simple.'),
    category: 'trend',
    pane: 'price',
    params: { periods: 5 },
    defaults: [9, 21],
    lines: null,
    // Each period in the colour of its horizon: short, medium, long, very long.
    colorBy: 'horizon',
  },
  VWAP: {
    label: msg('VWAP de séance'),
    short: 'VWAP',
    description: msg('Prix moyen pondéré par les volumes depuis l’ouverture du jour : la référence des intervenants en intraday.'),
    category: 'trend',
    pane: 'price',
    params: [],
    defaults: [],
    lines: ['VWAP'],
    colors: [ROLE.reference],
  },
  DWMYO: {
    label: msg('Ouvertures jour, semaine, mois, année'),
    short: 'DO WO MO YO',
    description: msg("Le prix d'ouverture du jour, de la semaine, du mois et de l'année, et celui du jour, de la semaine, du mois et de l'année d'avant (PDO, PWO, PMO, PYO, en pointillé, à cocher dans les réglages) : les niveaux que le marché vient retester."),
    category: 'trend',
    pane: 'price',
    params: [],
    defaults: [],
    lines: [msg('Jour'), msg('Semaine'), msg('Mois'), msg('Année'), msg('Jour précédent'), msg('Semaine précédente'), msg('Mois précédent'), msg('Année précédente')],
    colors: ['ink-2', 'open-week', 'open-month', 'series-5', 'ink-2', 'open-week', 'open-month', 'series-5'],
    hiddenByDefault: [4, 5, 6, 7],
  },
  FRACTALS: {
    label: msg('Fractales de Williams'),
    short: msg('Fractales'),
    description: msg('Un losange au-dessus de chaque plus haut qui dépasse les bougies de part et d’autre, un sous chaque plus bas : les retournements de court terme.'),
    category: 'trend',
    pane: 'price',
    params: [{ label: msg('Bougies de chaque côté'), min: 1, max: 10, step: 1 }],
    defaults: [2],
    lines: [msg('Plus hauts'), msg('Plus bas')],
    colors: [ROLE.signal, ROLE.band],
    dots: true,
  },
  SAR: {
    label: msg('SAR parabolique'),
    short: 'SAR',
    description: msg('Points qui suivent la tendance en se rapprochant du prix : un stop suiveur tout fait.'),
    category: 'trend',
    pane: 'price',
    params: [
      { label: msg('Départ (centièmes)'), min: 1, max: 20, step: 1 },
      { label: msg('Pas (centièmes)'), min: 1, max: 20, step: 1 },
      { label: msg('Maximum (centièmes)'), min: 1, max: 50, step: 1 },
    ],
    defaults: [2, 2, 20],
    lines: [msg('Points')],
    colors: [ROLE.signal],
    dots: true,
  },
  BOLL: {
    label: msg('Bandes de Bollinger'),
    short: 'BB',
    description: msg('Une moyenne entourée de deux écarts-types : les bandes se resserrent avant les grands mouvements.'),
    category: 'volatility',
    pane: 'price',
    params: [period(), { label: msg('Écarts-types'), min: 0.5, max: 5, step: 0.1 }],
    defaults: [20, 2],
    lines: [msg('Haute'), msg('Médiane'), msg('Basse')],
    // The oscillators' design: the bands as a main line round a washed zone, the average as their signal.
    colors: [ROLE.main, ROLE.signal, ROLE.main],
  },
  VOLSTOP: {
    label: msg('Stop ATR / ADR'),
    short: msg('Stop'),
    description: msg('Les lignes de stop à un multiple de la volatilité : sous le plus bas de chaque bougie pour un achat, au-dessus du plus haut pour une vente. La mesure au choix : l’ATR de l’unité affichée, ou l’ADR, l’amplitude journalière moyenne.'),
    category: 'volatility',
    pane: 'price',
    params: [{ label: msg('Mesure'), min: 0, max: 1, step: 1, choices: ['ATR', 'ADR'] }, period(), { label: msg('Multiple'), min: 0.1, max: 10, step: 0.1 }],
    defaults: [1, 20, 1.5],
    lines: [msg('Stop long'), msg('Stop court')],
    colors: [ROLE.band, ROLE.signal],
  },
  ADR: {
    label: msg('ADR %, amplitude journalière moyenne'),
    short: 'ADR %',
    description: msg('Ce que le titre parcourt en moyenne dans une journée, en % : de quoi juger si un stop ou un objectif est réaliste.'),
    category: 'volatility',
    pane: 'own',
    params: [period(msg('Jours'))],
    defaults: [20],
    lines: ['ADR %'],
    colors: [ROLE.main],
  },
  PE: {
    label: msg('P/E, cours sur bénéfice'),
    short: 'P/E',
    description: msg('Le cours du jour divisé par le bénéfice par action des douze derniers mois ; aucun sur une perte.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['P/E'],
    colors: [ROLE.reference],
    precision: 1,
  },
  FCFY: {
    label: msg('FCF Yield %, rendement du cash-flow libre'),
    short: 'FCF %',
    description: msg('Le cash-flow libre des douze derniers mois rapporté à la capitalisation du jour, en %.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['FCF %'],
    colors: [ROLE.third],
    precision: 2,
  },
  REVG: {
    label: msg('Croissance du CA, sur douze mois'),
    short: msg('CA %'),
    description: msg('Le chiffre d’affaires des douze derniers mois comparé aux douze mois d’un an plus tôt, en %, à chaque trimestre publié : l’activité qui grandit ou qui fond.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('CA %')],
    colors: [ROLE.main],
    precision: 1,
  },
  REVQ: {
    label: msg('Croissance du CA du trimestre, sur un an'),
    short: msg('CA trim. %'),
    description: msg('Le chiffre d’affaires du trimestre comparé au même trimestre un an plus tôt, en % : la croissance du moment, plus prompte à tourner que celle des douze mois. L’écart d’un trimestre à l’autre, en points, dit si elle accélère ou ralentit.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('CA trim. %')],
    colors: ['series-4'],
    precision: 1,
  },
  REVQQ: {
    label: msg('Croissance du CA, d’un trimestre à l’autre'),
    short: msg('CA séq. %'),
    description: msg('Le chiffre d’affaires du trimestre comparé au trimestre précédent, en % : la pente la plus récente, saisonnière pour certaines activités.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('CA séq. %')],
    colors: ['series-3'],
    precision: 1,
  },
  PS: {
    label: msg('P/S, capitalisation sur chiffre d’affaires'),
    short: 'P/S',
    description: msg('La capitalisation du jour divisée par le chiffre d’affaires des douze derniers mois : ce que le marché paie chaque dollar de ventes. Le ratio d’une valeur en forte croissance, dont les bénéfices sont trop jeunes pour un P/E parlant ; à lire avec la croissance.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['P/S'],
    colors: [ROLE.signal],
    precision: 1,
  },
  GM: {
    label: msg('Marge brute du trimestre'),
    short: msg('Marge brute %'),
    description: msg('Le bénéfice brut du trimestre sur son chiffre d’affaires, en % : ce que laisse une vente une fois fabriquée, avant la recherche et la vente. La première marge à céder quand le mélange des produits change ou que les prix baissent.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('Marge brute %')],
    colors: ['series-1'],
    precision: 1,
  },
  FCFM: {
    label: msg('Marge de cash-flow libre, sur douze mois'),
    short: msg('Marge FCF %'),
    description: msg('Le cash-flow libre des douze derniers mois sur leur chiffre d’affaires, en % : ce qu’il reste vraiment en caisse de chaque vente.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('Marge FCF %')],
    colors: [ROLE.third],
    precision: 1,
  },
  R40: {
    label: msg('Règle de 40'),
    short: msg('Règle de 40'),
    description: msg('La croissance du chiffre d’affaires sur douze mois plus la marge de cash-flow libre, en points : 40 et plus, la marque d’une société de croissance qui paie son chemin ; la ligne pointillée est à 40.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('Règle de 40')],
    colors: [ROLE.main],
    precision: 0,
  },
  OPM: {
    label: msg('Marge d’exploitation, sur douze mois'),
    short: msg('Marge op. %'),
    description: msg('Le résultat d’exploitation des douze derniers mois rapporté au chiffre d’affaires, en % : ce que l’entreprise garde de chaque vente avant intérêts et impôts. Une marge qui s’érode annonce souvent la baisse des bénéfices.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('Marge op. %')],
    colors: ['series-2'],
    precision: 1,
  },
  SHARES: {
    label: msg('Actions en circulation'),
    short: msg('Actions (M)'),
    description: msg('Les actions en circulation à chaque trimestre publié, en millions : en baisse, l’entreprise rachète ses actions ; en hausse, elle en émet ou en distribue à ses salariés.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('Actions (M)')],
    colors: ['ink-2'],
    precision: 1,
  },
  EVEBITDA: {
    label: msg('VE/EBITDA, valeur d’entreprise sur EBITDA'),
    short: msg('VE/EBITDA'),
    description: msg('Capitalisation du jour plus dette nette, sur l’EBITDA des douze derniers mois ; aucun sur un EBITDA négatif.'),
    category: 'fundamentals',
    pane: 'own',
    params: [],
    defaults: [],
    lines: [msg('VE/EBITDA')],
    colors: [ROLE.signal],
    precision: 1,
  },
  RS: {
    label: msg('Force relative face à un indice'),
    short: 'RS',
    description:
      msg("Le cours divisé par celui d'un indice ou d'un secteur (SPY, SMH…) : la courbe monte quand le titre fait mieux que lui, même s'ils baissent tous les deux."),
    category: 'trend',
    pane: 'own',
    params: [period(msg('Moyenne'))],
    defaults: [50],
    lines: ['RS', msg('Moyenne')],
    colors: [ROLE.main, ROLE.signal],
    benchmark: true,
    precision: 4,
  },
  ATR: {
    label: msg('ATR, amplitude moyenne'),
    short: 'ATR',
    description: msg('Ce que couvre une bougie en moyenne, gaps compris : la mesure pour poser un stop hors du bruit.'),
    category: 'volatility',
    pane: 'own',
    params: [period()],
    defaults: [14],
    lines: ['ATR'],
    colors: [ROLE.main],
  },
  FNG: {
    label: msg('Crypto Fear & Greed Index'),
    short: msg('F&G crypto'),
    description: msg(
      'L’humeur du marché crypto, de 0 (peur extrême, 25 et moins) à 100 (cupidité extrême, 76 et plus), publiée chaque jour depuis 2018 par alternative.me : volatilité et volume du bitcoin, réseaux sociaux, dominance, recherches. Chaque bougie porte la valeur du jour à sa clôture. À lire sur une valeur liée à la crypto (MSTR, COIN, IBIT, les mineurs) : une peur extrême accompagne souvent les creux, une cupidité extrême les excès.',
    ),
    category: 'sentiment',
    pane: 'own',
    params: [],
    defaults: [],
    lines: ['F&G'],
    colors: [ROLE.main],
    precision: 0,
    levels: { labels: [msg('Cupidité extrême'), msg('Neutre'), msg('Peur extrême')], defaults: [75, 50, 25], min: 0, max: 100 },
  },
  RSI: {
    label: msg('RSI, force relative'),
    short: 'RSI',
    description: msg('De 0 à 100, avec sa moyenne : au-dessus du seuil de surachat le titre est tendu, sous celui de survente il est lessivé.'),
    category: 'momentum',
    pane: 'own',
    params: [period(msg('Longueur')), period(msg('Moyenne du RSI'))],
    defaults: [14, 14],
    ownLevels: true,
    lines: ['RSI', msg('Moyenne')],
    // TradingView's: a line over a wash of its colour between the levels.
    colors: [ROLE.main, ROLE.signal],
    levels: { labels: [msg('Surachat'), msg('Milieu'), msg('Survente')], defaults: [70, 50, 30], min: 0, max: 100 },
  },
  MFI: {
    label: msg('MFI, flux monétaire'),
    short: 'MFI',
    description: msg('Un RSI pondéré par le volume, de 0 à 100 : au-dessus du seuil l’argent est entré trop vite, en dessous il est sorti trop vite.'),
    category: 'volume',
    pane: 'own',
    params: [period(msg('Longueur'))],
    defaults: [14],
    ownLevels: true,
    lines: ['MFI'],
    colors: [ROLE.main],
    levels: { labels: [msg('Surachat'), msg('Milieu'), msg('Survente')], defaults: [80, 50, 20], min: 0, max: 100 },
  },
  MACD: {
    label: msg('MACD'),
    short: 'MACD',
    description: msg("Écart entre deux moyennes exponentielles et sa ligne de signal : les croisements marquent un changement d'élan."),
    category: 'momentum',
    pane: 'own',
    params: [period(msg('Rapide')), period(msg('Lente')), period(msg('Signal'))],
    defaults: [12, 26, 9],
    lines: ['MACD', msg('Signal')],
    colors: [ROLE.main, ROLE.signal],
    signBars: true,
    levels: ZERO,
    // Two decimals, as the other oscillators: klinecharts' four say nothing more.
    precision: 2,
  },
  KDJ: {
    label: msg('Stochastique KDJ'),
    short: 'KDJ',
    description: msg('Place de la clôture dans le range des N dernières bougies, de 0 à 100, et ses lissages.'),
    category: 'momentum',
    pane: 'own',
    params: [period(), period(msg('Lissage K')), period(msg('Lissage D'))],
    defaults: [9, 3, 3],
    lines: ['K', 'D', 'J'],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main, ROLE.signal, ROLE.third],
    levels: { labels: [msg('Surachat'), msg('Milieu'), msg('Survente')], defaults: [80, 50, 20], min: 0, max: 100 },
  },
  CCI: {
    label: msg('CCI'),
    short: 'CCI',
    description: msg('Écart du prix typique à sa moyenne : au-delà de ±100, le mouvement sort de l’ordinaire.'),
    category: 'momentum',
    pane: 'own',
    params: [period()],
    defaults: [20],
    lines: ['CCI'],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main],
    levels: { labels: [msg('Haut'), msg('Zéro'), msg('Bas')], defaults: [100, 0, -100], min: -500, max: 500 },
  },
  WR: {
    label: msg('Williams %R'),
    short: '%R',
    description: msg('Comme la stochastique, de 0 à −100 : près de 0 le titre est suracheté.'),
    category: 'momentum',
    pane: 'own',
    params: { periods: 3 },
    defaults: [14],
    lines: null,
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main, ROLE.signal, ROLE.third],
    levels: { labels: [msg('Surachat'), msg('Milieu'), msg('Survente')], defaults: [-20, -50, -80], min: -100, max: 0 },
  },
  ROC: {
    label: msg('Taux de variation'),
    short: 'ROC',
    description: msg('Variation en % sur N bougies, avec sa moyenne.'),
    category: 'momentum',
    pane: 'own',
    params: [period(), period(msg('Moyenne'))],
    defaults: [12, 6],
    lines: ['ROC', msg('Moyenne')],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.main, ROLE.signal],
    levels: ZERO,
  },
  AO: {
    label: msg('Awesome Oscillator'),
    short: 'AO',
    description: msg('Écart entre les moyennes rapide et lente du point médian, en histogramme.'),
    category: 'momentum',
    pane: 'own',
    params: [period(msg('Rapide')), period(msg('Lente'))],
    defaults: [5, 34],
    lines: [],
    signBars: true,
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    levels: ZERO,
  },
  EWO: {
    label: msg('Elliott Wave Oscillator'),
    short: 'EWO',
    description: msg('Moyenne rapide moins moyenne lente de la clôture (5 et 35), en histogramme, avec ses bandes à 60 % de l’extrême des 100 dernières barres : une barre au-delà de la bande signe la vague 3, le retour vers zéro la vague 4, un nouveau plus haut du prix sur une barre plus basse la divergence de la vague 5.'),
    category: 'momentum',
    pane: 'own',
    params: [period(msg('Rapide')), period(msg('Lente')), period(msg('Fenêtre des bandes'), 1000), { label: msg('Bandes, % de l’extrême'), min: 10, max: 100, step: 5 }],
    defaults: [5, 35, 100, 60],
    lines: [msg('Bande haute'), msg('Bande basse')],
    colors: [ROLE.band, ROLE.band],
    bars: true,
    signBars: true,
    precision: 2,
    levels: ZERO,
  },
  DONCH: {
    label: msg('Canal de Donchian'),
    short: 'Donchian',
    description: msg('Le plus haut et le plus bas des N dernières barres : les niveaux d’une cassure, et la sortie suiveuse d’une tendance.'),
    category: 'trend',
    pane: 'price',
    params: [period()],
    defaults: [20],
    lines: [msg('Haute'), msg('Médiane'), msg('Basse')],
    colors: [ROLE.main, ROLE.signal, ROLE.main],
  },
  DISTHIGH: {
    label: msg('Distance au plus haut'),
    short: 'D·PH',
    description: msg('Où la clôture se tient sous le plus haut des N dernières barres (252 : un an), en % : 0 sur un nouveau plus haut.'),
    category: 'trend',
    pane: 'own',
    params: [period(msg('Barres du plus haut'), 2000)],
    defaults: [252],
    lines: ['%'],
    colors: [ROLE.main],
    precision: 1,
    levels: ZERO,
  },
  DMI: {
    label: msg('DMI et ADX'),
    short: 'DMI',
    description: msg('Direction (+DI, −DI) et force de la tendance (ADX) : au-dessus de 25, la tendance est établie.'),
    category: 'momentum',
    pane: 'own',
    // The ADX smoothed over the DI's own period, as TradingView's default; the ADXR averages it with its value N bars ago.
    params: [period(), period(msg('Recul de l’ADXR'))],
    defaults: [14, 6],
    lines: ['+DI', '−DI', 'ADX', 'ADXR'],
    // Two decimals, as the other oscillators: klinecharts' four crowd its scale.
    precision: 2,
    colors: [ROLE.up, ROLE.down, ROLE.main, ROLE.signal],
    levels: { labels: [msg('Tendance établie')], defaults: [25], min: 0, max: 100 },
  },
  VOL: {
    label: msg('Volume'),
    short: msg('Vol.'),
    description: msg('Volume échangé par bougie, avec ses moyennes.'),
    category: 'volume',
    pane: 'own',
    params: { periods: 3 },
    defaults: [20],
    lines: null,
    colors: [ROLE.signal, ROLE.band, ROLE.third],
  },
  VRVP: {
    label: msg('Volume profile (plage visible)'),
    short: msg('Volume profile'),
    description:
      msg("Le volume échangé à chaque niveau de prix sur les bougies à l'écran : la zone de valeur, où s'est fait 70 % du volume, et le POC, le prix le plus échangé."),
    category: 'volume',
    pane: 'price',
    params: [
      { label: msg('Lignes de prix'), min: 6, max: 500, step: 1 },
      { label: msg('Zone de valeur (%)'), min: 50, max: 95, step: 1 },
      { label: msg('Largeur (% du graphique)'), min: 10, max: 60, step: 1 },
    ],
    defaults: [24, 70, 30],
    hitTest: 'volume-profile',
    lines: [msg('Acheteurs'), msg('Vendeurs'), 'POC'],
    // One blue, its sellers drawn lighter; the point of control in gold.
    colors: ['profile', 'profile', 'profile-poc'],
    bars: true,
  },
  VOLB: {
    label: msg('Barres de volume'),
    short: msg('Barres de volume'),
    description: msg('Volume coloré selon sa force : fort, faible, ou churn quand beaucoup de volume bouge peu le prix. Colore aussi les bougies.'),
    category: 'volume',
    pane: 'own',
    params: [
      period(msg('Moyenne')),
      period(msg('Fenêtre du churn')),
      { label: msg('Volume minimal'), min: 0, max: 1e9, step: 1 },
      { label: msg('Seuil fort (× moyenne)'), min: 1, max: 20, step: 0.1 },
      { label: msg('Seuil faible (× moyenne)'), min: 0.01, max: 1, step: 0.01 },
    ],
    defaults: [20, 30, 0, 3, 0.25],
    companion: 'candles',
    legend: 'volume-bars',
    lines: VOLUME_SLOTS,
    colors: VOLUME_PALETTE,
    bars: true,
  },
  RVOL: {
    label: msg('Volume relatif'),
    short: 'RVOL',
    description:
      msg('Le volume de la bougie face au volume habituel : à la même heure des séances précédentes en intraday, aux bougies précédentes sinon. Au-dessus de 1, plus que d’habitude.'),
    category: 'volume',
    pane: 'own',
    params: [period(msg('Séances'))],
    defaults: [20],
    lines: ['RVOL'],
    colors: [ROLE.main],
    levels: { labels: [msg('Habituel'), msg('Fort')], defaults: [1, 2], min: 0, max: 100 },
    precision: 2,
    bars: true,
  },
  CMF: {
    label: msg('Chaikin Money Flow'),
    short: 'CMF',
    description: msg('La clôture placée dans la barre, pondérée par le volume, sur N barres : l’argent des acheteurs au-dessus de zéro, celui des vendeurs en dessous.'),
    category: 'volume',
    pane: 'own',
    params: [period()],
    defaults: [20],
    lines: ['CMF'],
    colors: [ROLE.main],
    precision: 3,
    levels: ZERO,
  },
  OBV: {
    label: msg('On-Balance Volume'),
    short: 'OBV',
    description: msg('Cumul du volume, ajouté quand le titre monte, retranché quand il baisse : confirme ou contredit la tendance.'),
    category: 'volume',
    pane: 'own',
    params: [period(msg('Moyenne'))],
    defaults: [30],
    lines: ['OBV', msg('Moyenne')],
    // A running total in shares: whole, in thousands, millions, billions, as the volume.
    precision: 0,
    bigNumbers: true,
    colors: [ROLE.main, ROLE.signal],
  },
} as const satisfies Record<string, Entry>);

export type IndicatorName = keyof typeof CATALOG;
export const INDICATOR_NAMES = Object.keys(CATALOG) as IndicatorName[];
export const isIndicatorName = (id: string): id is IndicatorName => id in CATALOG;
export const entryOf = (name: IndicatorName): Entry => CATALOG[name];

export { DEFAULT_BENCHMARK };

export type IndicatorSetting = {
  name: IndicatorName;
  // What the comparative strength reads the stock against (RS).
  benchmark?: string;
  params: number[];
  colors: ColorChoice[];
  width: number;
  visible: boolean;
  levels?: Level[];
  // The lines unticked in the settings, by index: drawn transparent and left out of the legend.
  hiddenLines?: number[];
  // Each line's stroke by index, plain when absent.
  dashes?: DrawingDash[];
  // A pane of its own folded down to its legend's line.
  collapsed?: boolean;
};

export type Level = { value: number; color: ColorChoice; visible: boolean };
export const LEVEL_COLOR: ColorChoice = 'level';
const defaultLevels = (entry: Entry): Level[] | undefined =>
  entry.levels?.defaults.map((value) => ({ value, color: LEVEL_COLOR, visible: true }));

export const LINE_WIDTHS = [1, 1.5, 2, 3] as const;
export const DEFAULT_WIDTH = 1.5;

export const periodList = (entry: Entry) => ('periods' in entry.params ? entry.params.periods : null);

// Line names for the settings: the periods themselves when the lines follow them.
export const lineLabels = (entry: Entry, params: readonly number[]) => entry.lines ?? params.map(String);

// A line's colour: its role's, or for a moving average its horizon's, unless another line already wears it.
function colorFor(entry: Entry, params: readonly number[], i: number, taken: readonly ColorChoice[]): ColorChoice {
  const wanted = entry.colorBy === 'horizon' ? horizonColor(params[i] ?? 0) : (entry.colors?.[i] ?? SERIES_COLORS[i]!);
  if (entry.colorBy !== 'horizon' || !taken.includes(wanted)) return wanted;
  return SERIES_COLORS.find((c) => !taken.includes(c)) ?? wanted;
}

export function defaultColors(entry: Entry, params: readonly number[]): ColorChoice[] {
  const colors: ColorChoice[] = [];
  for (const i of lineLabels(entry, params).keys()) colors.push(colorFor(entry, params, i, colors));
  return colors;
}

export const defaultSetting = (name: IndicatorName): IndicatorSetting => {
  const entry = entryOf(name);
  return {
    name,
    params: [...entry.defaults],
    colors: defaultColors(entry, entry.defaults),
    width: DEFAULT_WIDTH,
    visible: true,
    ...(entry.levels ? { levels: defaultLevels(entry) } : {}),
    ...(entry.hiddenByDefault ? { hiddenLines: [...entry.hiddenByDefault] } : {}),
  };
};

// Colours stay with their lines: a period added takes the first hue still free, in the fixed order.
// New lines take their default colour (a moving average its horizon's); the ones already there keep theirs.
export function withParams(setting: IndicatorSetting, params: number[]): IndicatorSetting {
  const entry = entryOf(setting.name);
  const colors: ColorChoice[] = [];
  for (const i of lineLabels(entry, params).keys()) {
    colors.push(setting.colors[i] ?? colorFor(entry, params, i, [...colors, ...setting.colors]));
  }
  return { ...setting, params, colors };
}

// A stored setting that no longer fits the catalog falls back to the defaults rather than breaking the chart.
export function sanitize(setting: IndicatorSetting): IndicatorSetting {
  const entry = entryOf(setting.name);
  const periods = periodList(entry);
  const fits = periods !== null
    ? setting.params.length >= 1 && setting.params.length <= periods
    : setting.params.length === entry.defaults.length;
  if (!fits) return defaultSetting(setting.name);
  const levelsFit =
    setting.levels?.length === entry.levels?.defaults.length &&
    (setting.levels ?? []).every((level) => Number.isFinite(level.value));
  const levels = entry.levels && !levelsFit ? { levels: defaultLevels(entry) } : {};
  // Lines added to an indicator since it was saved: its colours kept, the new ones appended, hidden if offered so.
  const wanted = lineLabels(entry, setting.params).length;
  const had = setting.colors.length;
  const colors =
    had === wanted
      ? {}
      : periods === null && had < wanted
        ? { colors: [...setting.colors, ...defaultColors(entry, setting.params).slice(had)], hiddenLines: [...(setting.hiddenLines ?? []), ...(entry.hiddenByDefault ?? []).filter((i) => i >= had)] }
        : { colors: defaultColors(entry, setting.params) };
  return { ...setting, ...levels, ...colors };
}

// The indicators on screen as Hermes reads them, with the trader's settings: one turned off in its settings is not.
export const shownIndicators = (settings: readonly IndicatorSetting[]): AnalysisIndicator[] =>
  settings.filter((s) => s.visible).map((s) => ({ name: s.name, params: [...s.params], ...(s.benchmark ? { benchmark: s.benchmark } : {}) }));

// The settings apart from one another: « RSI 14 · 14 » reads as two, not as one number.
export const paramsText = (setting: IndicatorSetting) => {
  const specs = entryOf(setting.name).params;
  const shown = setting.params.map((value, i) => {
    const choices = Array.isArray(specs) ? (specs as readonly Param[])[i]?.choices : undefined;
    return choices?.[value] ?? value.toLocaleString(locale());
  });
  return [...shown, ...(entryOf(setting.name).benchmark ? [setting.benchmark ?? DEFAULT_BENCHMARK] : [])].join(' · ');
};

export const ownsPane = (setting: IndicatorSetting) => entryOf(setting.name).pane === 'own';

// What a pane of its own can do among the others: fold, go up, go down. Nothing for an indicator drawn on the prices.
export type PaneControls = { collapse: boolean; up: boolean; down: boolean };
export function paneControls(list: readonly IndicatorSetting[], name: IndicatorName): PaneControls {
  const panes = list.filter(ownsPane);
  const at = panes.findIndex((setting) => setting.name === name);
  return at < 0 ? { collapse: false, up: false, down: false } : { collapse: true, up: at > 0, down: at < panes.length - 1 };
}

// The panes under the price one follow the list's order: moving one swaps it with its neighbour among them.
export function movePane(list: readonly IndicatorSetting[], name: IndicatorName, step: -1 | 1): IndicatorSetting[] {
  const panes = list.flatMap((setting, index) => (ownsPane(setting) ? [index] : []));
  const at = panes.findIndex((index) => list[index]!.name === name);
  const other = panes[at + step];
  if (at < 0 || other === undefined) return [...list];
  const next = [...list];
  [next[panes[at]!], next[other]] = [next[other]!, next[panes[at]!]!];
  return next;
}
