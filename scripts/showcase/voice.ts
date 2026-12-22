/// <reference lib="dom" />
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { t } from '../../shared/i18n.ts';
import { THEME_STORAGE_KEY } from '../../web/src/theme.ts';
import { LANGUAGE_STORAGE_KEY } from '../../web/src/language.ts';
import { mantraRead } from '../../engine/src/browser-fixtures.ts';
import { fakeSimulation } from '../../engine/src/testing/fake-alpaca.ts';
import { openDatabase } from '../../engine/src/db/database.ts';
import { createDesk } from '../../engine/src/desk.ts';
import { createPushFeed } from '../../engine/src/http.ts';
import { registerAnalysisTools } from '../../engine/src/mcp/analysis-tools.ts';
import { DESK_CLOCK } from '../../engine/src/mcp/common.ts';
import { fakeServer } from '../../engine/src/mcp/fake-mcp-server.ts';
import { registerVoiceTools } from '../../engine/src/mcp/voice-tools.ts';
import { buildServer } from '../../engine/src/server.ts';
import { createDeskVoice } from '../../engine/src/voice/desk-voice.ts';
import { FIRST_LIST } from '../../engine/src/watchlist/watchlists-store.ts';
import { VERSION as CHART_PREFS_VERSION } from '../../web/src/chart/chart-prefs-migrations.ts';
import { caption, endCard, labelDemoPrices, launch, MA, PROFILE, say, SHOWCASE_LANG, toMp4, VIEWPORT, VOLUME_BARS } from './capture.ts';
import { SHOWCASE_LIST } from './seed.ts';

// The desk driven by voice, as a silent film and a picture: the bar listens, shows the words heard, Hermes thinks, then
// answers aloud while he works the desk, his words in subtitles; the analysis he launches lands minutes later, on the
// chart and in his window. A replay on a desk of its own (the Simulation on generated prices): the words heard, his tools and his
// analysis are given here, as the engine and Hermes would give them in a real turn, and both voices are stand-in sounds
// for the bars to draw. npm run showcase shoots it with the pictures; on its own: npm run showcase:voice [folder].
// Needs the page built (npm run build).
const ROOT = resolve(import.meta.dirname, '../..');
const WEB_ROOT = join(ROOT, 'dist/web');
const FILM = 'flight-desk-voice';
const STILL = '19-voix';
const MIC_RATE = 48_000;
const VOICE_RATE = 24_000;
// How long Hermes thinks before his first word.
const THINK_MS = 1_400;
const SETTLE_MS = 1_500;

// A voice for the bars to draw: a pitch and its harmonics, in syllables, with a breath now and then (the trader's, for
// the page to hear his sentence end; Hermes speaks on, his bars lit throughout).
function voiceLike(seconds: number, rate: number, pitch: number, breaths = true): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const at = i / rate;
    phase += (2 * Math.PI * pitch * (1 + 0.08 * Math.sin(2 * Math.PI * 0.7 * at))) / rate;
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 3.2 * at + Math.sin(2 * Math.PI * 0.9 * at))) ** 0.5;
    const breath = !breaths || Math.sin(2 * Math.PI * 0.35 * at) > -0.85 ? 1 : 0;
    let wave = 0;
    for (let h = 1; h <= 6; h++) wave += Math.sin(h * phase) / h;
    out[i] = 0.3 * syllable * breath * wave;
  }
  return out;
}
const pcm16 = (samples: Float32Array) => Buffer.from(Int16Array.from(samples, (s) => Math.round(s * 32_767)).buffer);
// The seconds a sentence takes aloud.
const aloud = (words: string) => Math.max(3, words.split(/\s+/).length / 2.6);
// His words as a subtitle, the film being silent.
const showSaid = (page: Page, words: string, on = true) => (on ? caption(page, say(`Hermes : « ${words} »`, `Hermes: “${words}”`), true) : Promise.resolve());

type Bar = { time: number; high: number; low: number; close: number };
// The analysis Hermes records minutes after he is asked, as the analyst would: the reading in the desk's shape, its
// levels drawn on the chart and a plan for the ticket. His words are given here; the levels are the chart's own (the
// fall's highs, its low) and the close he waits for.
function analysisOf(bars: readonly Bar[], level: number) {
  const cents = (value: number) => Math.round(value * 100) / 100;
  const shown = (value: number) => (Number.isInteger(value) ? String(value) : say(value.toFixed(2).replace('.', ','), value.toFixed(2)));
  const highest = (from: number, to: number) => bars.slice(from, to).reduce((top, bar) => (bar.high > top.high ? bar : top));
  // The fall's last top, then the lower high its bounce stalled at: twice the risk away, the target.
  const top = highest(-66, -46);
  const lower = highest(-44, -28);
  const bounce = highest(-6, -1);
  const low = cents(Math.min(...bars.slice(-60).map((bar) => bar.low)));
  const stop = cents(low - 0.4);
  const target = cents(lower.high);
  const [l, lo, hi, tp] = [level, low, top.high, target].map((value) => shown(cents(value)));
  const at = (bar: Bar, price: number) => ({ time: DESK_CLOCK.format(bar.time), price });
  // A level across the chart, named on its left.
  const named = (price: number, text: string, textPosition = 'above') => ({ tool: 'horizontalStraightLine' as const, points: [at(bars.at(-1)!, price)], style: { text, textAlign: 'left', textPosition } });
  // A zone, from the fall's top on.
  const zone = (high: number, below: number, text: string) => ({ tool: 'rect' as const, points: [at(top, high), at(bars.at(-1)!, below)], style: { extend: 'right', text, textAlign: 'left', textBaseline: 'middle' } });
  const analysis = say(
    [
      `Nvidia baisse encore en 15 minutes : plus hauts plus bas, plus bas plus bas. Pas d’achat pour l’instant : le rebond n’est vrai qu’à la clôture au-dessus de ${l}.`,
      '## En bref',
      `- La baisse depuis ${hi} est intacte : chaque rebond a calé sous les sommets descendants.`,
      `- Le plus bas à ${lo} est la dernière défense.`,
      `- Une clôture au-dessus de ${l}, et la route s’ouvre vers ${tp}.`,
      '## Niveaux',
      `- ${tp} — zone des vendeurs, premier objectif`,
      `- ${l} — clôture au-dessus : rebond confirmé, entrée`,
      `- ${lo} — le plus bas, invalidation`,
      '## Scénarios',
      `- Haussier : clôture au-dessus de ${l}, le rebond file vers ${tp}.`,
      `- Baissier : clôture sous ${lo}, la baisse continue.`,
      '## À surveiller',
      `- La clôture de chaque bougie de 15 minutes à ${l} : une mèche au-dessus n’est pas une clôture.`,
      '## Détail',
      `Sommets descendants ${hi} puis ${tp}, plus bas à ${lo}. Entrée ${l}, stop ${shown(stop)}, objectif ${tp}.`,
    ].join('\n'),
    [
      `Nvidia is still falling on the 15-minute chart: lower highs, lower lows. No long yet: the bounce is real only on a close back above ${l}.`,
      '## In short',
      `- The fall from ${hi} is intact: every bounce has stalled under the falling highs.`,
      `- The low at ${lo} is the last line of defence.`,
      `- A close above ${l}, and the way opens to ${tp}.`,
      '## Levels',
      `- ${tp} — the sellers’ zone, first target`,
      `- ${l} — a close above: the bounce confirmed, entry`,
      `- ${lo} — the low, invalidation`,
      '## Scenarios',
      `- Bullish: a close above ${l}, the bounce runs to ${tp}.`,
      `- Bearish: a close below ${lo}, the fall goes on.`,
      '## What to watch',
      `- The close of each 15-minute bar at ${l}: a wick above is not a close.`,
      '## Detail',
      `Falling highs ${hi} then ${tp}, lows down to ${lo}. Entry ${l}, stop ${shown(stop)}, target ${tp}.`,
    ].join('\n'),
  );
  return {
    analysis,
    bias: 'haussier' as const,
    plan: { entry: level, stop, target, invalidation: say(`Clôture sous ${lo}.`, `A close below ${lo}.`) },
    drawings: [
      { tool: 'segment' as const, points: [at(lower, lower.high), at(bounce, bounce.high)], style: { text: say('Sommets descendants', 'Falling highs'), textAlign: 'center', textPosition: 'above' } },
      zone(target, cents(target - 1.4), say('Vendeurs', 'Sellers')),
      zone(cents(low + 0.9), low, say('Dernière défense', 'Last line of defence')),
      named(level, say('Clôture au-dessus : rebond confirmé', 'A close above: the bounce confirmed')),
    ],
  };
}

// A recorded voice: mono samples and their rate.
export type Take = { samples: Float32Array; rate: number };
// What a film may give the scene: real takes of each turn (the trader's sentence, Hermes' answer) in place of the
// stand-in sounds, the level Hermes names, and no subtitles of its own (a film that subtitles the scene itself).
type VoiceOptions = { takes?: { said: Take; answer: Take }[]; level?: number; captions?: boolean };

// The voice film, into `out`: its WebM, where the desk is drawn in it, where its end card starts, and for each turn
// when the trader starts speaking and when Hermes' answer is sent, and when his analysis lands (seconds into the WebM).
export async function voiceFilm(
  browser: Browser,
  out: string,
  { takes, level: named, captions = true }: VoiceOptions = {},
): Promise<{ file: string; start: number; scene: number; marks: { said: number; answered: number }[]; landed: number }> {
  if (!existsSync(join(WEB_ROOT, 'index.html'))) throw new Error(`Interface absente de ${WEB_ROOT} : lance npm run build.`);
  mkdirSync(out, { recursive: true });
  // The Simulation the demo engine runs on, on the fake Alpaca's generated prices: its quotes move, the watchlist's with
  // them.
  const { broker } = await fakeSimulation({ follow: SHOWCASE_LIST, tradeEveryMs: 1000 });
  const pushes = createPushFeed();
  const voice = createDeskVoice((event) => pushes.push(STREAM_EVENT.voice, event));
  const desk = createDesk(openDatabase(':memory:'), broker, Date.now, { voice });
  // The demo's first watchlist.
  desk.watchlists.seed(FIRST_LIST, SHOWCASE_LIST);
  const app = buildServer({ ...desk, allowedHosts: new Set(['127.0.0.1']), logger: false, webRoot: WEB_ROOT, pushes: pushes.feed });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const lastBar = (await broker.bars('NVDA', '15m')).at(-1)!;
  const last = lastBar.close;
  const tools = fakeServer();
  registerVoiceTools(tools.server, { voice, instruments: () => broker.instruments(), account: desk.account, watchlists: () => desk.watchlists.all(), lastPrice: async () => last });
  // His analyses as the desk's buttons ask them: kept as pending, answered further down as the analyst would.
  registerAnalysisTools(tools.server, {
    analyses: desk.analyses,
    drawings: desk.drawings,
    drawingSets: desk.drawingSets,
    requiredIndicators: () => [],
    waveReference: () => '',
    bars: (symbol, period) => broker.bars(symbol, period),
    chartSession: () => 'regular',
    fundamentals: async () => null,
    company: async () => null,
    fearGreed: async () => [],
    news: () => ({ state: 'off', problem: null, items: [] }),
    stockNews: () => null,
    account: desk.account,
    discreet: () => false,
    priceAlerts: desk.priceAlerts.waiting,
    talking: voice.screen,
    onAnswer: (analysis) => pushes.push(STREAM_EVENT.analysis, analysis),
    ask: async (request) => ({ analysis: desk.analyses.create(request, Date.now()) }),
    told: voice.did,
    now: Date.now,
  });
  // The close Hermes waits for, a little above the last price.
  const level = named ?? Math.ceil(last) + 2;
  const show = captions ? caption : async () => {};

  // What the trader says, what the engine heard of it, what Hermes does on the desk and says back. His first answer is
  // to the trader's feeling, not to the chart alone.
  const firstAnswer = say(
    `Voilà Nvidia. Ça, c’est la peur de rater le mouvement : il fait encore des plus bas plus bas, rien n’a tourné. Laisse-le te donner raison d’abord, une clôture au-dessus de ${level}.`,
    `Here's Nvidia. That's the fear of missing out talking: it's still making lower lows, nothing has turned. Let it prove you right first, a close back above ${level}.`,
  );
  // An analysis takes the analyst minutes: he says it is launched, and the desk tells the trader when it is in.
  const secondAnswer = say('C’est lancé : une analyse complète de Nvidia, dans ma fenêtre d’ici quelques minutes.', 'On it: a full analysis of Nvidia, in my window in a few minutes.');
  const turns = [
    {
      speech: 3.4,
      heard: say('Nvidia avec le RSI. Je sens que ça va rebondir, je veux pas le rater', 'Nvidia with the RSI. I feel it’s about to bounce, I don’t want to miss it'),
      answer: aloud(firstAnswer),
      act: async (page: Page) => {
        await tools.call('show_on_desk', { symbol: 'NVDA', period: '15m' });
        await tools.call('set_indicators', { add: ['RSI'] });
        await showSaid(page, firstAnswer, captions);
      },
    },
    {
      speech: 2.6,
      heard: say('T’as raison. Fais-moi ton analyse complète', 'You’re right. Give me your full analysis'),
      answer: aloud(secondAnswer),
      act: async (page: Page) => {
        await tools.call('request_analysis', { symbol: 'NVDA', period: '15m', kind: 'standard' });
        await showSaid(page, secondAnswer, captions);
      },
    },
  ];

  const context = await browser.newContext({ viewport: VIEWPORT, recordVideo: { dir: out, size: VIEWPORT } });
  try {
    const page = await context.newPage();
    // The WebM starts with the page: the turns' marks count from here.
    const born = Date.now();
    const marks: { said: number; answered: number }[] = [];
    page.on('pageerror', (failure) => console.error('Erreur de la page :', failure.message));
    await mantraRead(page);
    await labelDemoPrices(page);
    await page.addInitScript(
      ([themeKey, languageKey, lang, rate]) => {
        localStorage.setItem(themeKey, 'dark');
        localStorage.setItem(languageKey, lang);
        // The microphone: a stream the showcase speaks into, when it says so.
        const mic = new AudioContext({ sampleRate: rate });
        const into = mic.createMediaStreamDestination();
        navigator.mediaDevices.getUserMedia = () => Promise.resolve(into.stream);
        Object.assign(window, {
          speak: (samples: number[], at: number) =>
            new Promise((done) => {
              const buffer = mic.createBuffer(1, samples.length, at);
              buffer.getChannelData(0).set(samples);
              const source = mic.createBufferSource();
              source.buffer = buffer;
              source.connect(into);
              source.onended = done;
              source.start();
            }),
        });
      },
      [THEME_STORAGE_KEY, LANGUAGE_STORAGE_KEY, SHOWCASE_LANG, MIC_RATE] as const,
    );
    await page.request.put(new URL(`/api/prefs/language`, url).href, { data: JSON.stringify(SHOWCASE_LANG), headers: { 'content-type': 'application/json' } });
    // The demo's volumes are even: its strong and weak bars told apart from half and one and a half times the average.
    const volume = { ...VOLUME_BARS, params: [20, 30, 0, 1.5, 0.55] };
    await page.request.put(new URL('/api/prefs/chart', url).href, { data: JSON.stringify({ version: CHART_PREFS_VERSION, period: '15m', indicators: [MA, PROFILE, volume] }), headers: { 'content-type': 'application/json' } });
    // Each sentence the page sends: the words heard shown, a moment to think, then his voice.
    let turn = 0;
    let session = '';
    await page.route(`**${API.voiceTurn}**`, async (route) => {
      const now = turns[turn++];
      if (!now) return route.fulfill({ status: 204 });
      session = new URL(route.request().url()).searchParams.get('session')!;
      voice.begin(session, now.heard);
      await new Promise((wait) => setTimeout(wait, THINK_MS));
      const answer = takes?.[turn - 1]?.answer ?? { samples: voiceLike(now.answer, VOICE_RATE, 105, false), rate: VOICE_RATE };
      marks[turn - 1]!.answered = (Date.now() - born) / 1000;
      await route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'x-audio-rate': String(answer.rate) }, body: pcm16(answer.samples) });
    });
    const opened = Date.now();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: t('Achat'), exact: true }).waitFor();
    const start = (Date.now() - opened) / 1000;
    await page.waitForTimeout(SETTLE_MS);
    await page.mouse.move(VIEWPORT.width - 10, VIEWPORT.height - 10);

    await show(page, say('⌘E, et tu parles à ton desk', '⌘E, and talk to your desk'));
    await page.waitForTimeout(1_500);
    await page.keyboard.press('ControlOrMeta+e');
    const status = page.locator('[role=status][data-session]');
    for (const [i, each] of turns.entries()) {
      // The turn ends on the key (the voice's default): after Hermes answers, the bar waits for it to listen again.
      if (i > 0) await page.keyboard.press('ControlOrMeta+e');
      await status.getByText(t('Hermes écoute')).waitFor();
      await page.waitForTimeout(800);
      const said = takes?.[i]?.said ?? { samples: voiceLike(each.speech, MIC_RATE, 150), rate: MIC_RATE };
      marks.push({ said: (Date.now() - born) / 1000, answered: NaN });
      await page.evaluate(
        ([samples, at]) => (window as unknown as { speak: (s: number[], r: number) => Promise<void> }).speak(samples, at),
        [[...said.samples], said.rate] as [number[], number],
      );
      // The microphone's last block in, then the key sends the sentence.
      await page.waitForTimeout(300);
      await page.keyboard.press('ControlOrMeta+e');
      await status.getByText(t('Hermes parle')).waitFor({ timeout: 15_000 });
      await each.act(page);
      await status.getByText(t('Hermes attend')).waitFor({ timeout: 15_000 });
      await show(page, null);
      voice.end(session);
    }
    // Minutes later, as the analyst answers: his levels land on the chart, the banner tells it, his window opens on it.
    await show(page, say('Quelques minutes plus tard', 'A few minutes later'));
    await page.waitForTimeout(2_000);
    const answer = analysisOf(await broker.bars('NVDA', '15m'), level);
    const recorded = await tools.call('record_chart_analysis', { id: desk.analyses.pending()[0]!.id, ...answer });
    if ('error' in recorded) throw new Error(`Analyse refusée : ${String(recorded.error)}`);
    const landed = (Date.now() - born) / 1000;
    await show(page, null);
    await page.waitForTimeout(2_000);
    await page.getByRole('button', { name: t('Ouvrir l’analyse de {symbol} sur le graphique', { symbol: 'NVDA' }) }).click();
    await page.getByText(t('Niveaux'), { exact: true }).waitFor();
    await page.mouse.move(VIEWPORT.width - 10, VIEWPORT.height - 10);
    await page.waitForTimeout(2_500);
    // The README's picture: his levels on the chart, his reading in his window.
    await page.screenshot({ path: join(out, `${STILL}.png`) });
    await page.waitForTimeout(3_000);
    await show(page, say('Il lit le graphique. Et toi.', 'He reads the chart. And you.'));
    await page.waitForTimeout(2_500);
    await show(page, null);
    const scene = (Date.now() - opened) / 1000;
    await endCard(page, {
      title: 'Flight Desk',
      tagline: say('Parle à ton desk de trading', 'Talk to your trading desk'),
      link: 'github.com/hivian/flight-desk',
    });
    await page.waitForTimeout(4_000);

    const video = page.video()!;
    await context.close();
    const file = join(out, `${FILM}.webm`);
    renameSync(await video.path(), file);
    return { file, start, scene, marks, landed };
  } finally {
    await context.close();
    await app.close();
    broker.close();
  }
}

// On its own: the voice film as an MP4, and its picture.
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const out = resolve(process.argv[2] ?? join(ROOT, 'showcase'));
  const browser = await launch();
  try {
    const { file, start } = await voiceFilm(browser, out);
    console.log(`Prêt dans ${out} : ${toMp4(file, start)} et ${STILL}.png`);
  } finally {
    await browser.close();
  }
}
