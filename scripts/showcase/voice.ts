/// <reference lib="dom" />
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { t } from '../../shared/i18n.ts';
import { parisDay } from '../../shared/time.ts';
import { THEME_STORAGE_KEY } from '../../web/src/theme.ts';
import { LANGUAGE_STORAGE_KEY } from '../../web/src/language.ts';
import { returningTrader } from '../../engine/src/browser-fixtures.ts';
import { FakeGateway } from '../../engine/src/broker/fake-gateway.ts';
import { openDatabase } from '../../engine/src/db/database.ts';
import { createDesk } from '../../engine/src/desk.ts';
import { createPushFeed } from '../../engine/src/http.ts';
import { registerChartTools } from '../../engine/src/mcp/chart-tools.ts';
import { fakeServer } from '../../engine/src/mcp/fake-mcp-server.ts';
import { registerVoiceTools } from '../../engine/src/mcp/voice-tools.ts';
import { buildServer } from '../../engine/src/server.ts';
import { createDeskVoice } from '../../engine/src/voice/desk-voice.ts';
import { FIRST_LIST } from '../../engine/src/watchlist/watchlists-store.ts';
import { caption, endCard, launch, say, SHOWCASE_LANG, toMp4, VIEWPORT } from './capture.ts';

// The desk driven by voice, as a silent film and a picture: the bar listens, shows the words heard, Hermes thinks, then
// answers aloud while he works the desk, his words in subtitles. A replay on a desk of its own (simulated broker): the
// words heard and his tools are given here, as the engine and Hermes would give them in a real turn, and both voices
// are stand-in sounds for the bars to draw. The presentation film opens on it (npm run showcase); on its own:
// npm run showcase:voice [folder]. Needs the page built (npm run build).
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

// A recorded voice: mono samples and their rate.
export type Take = { samples: Float32Array; rate: number };
// What a film may give the scene: real takes of each turn (the trader's sentence, Hermes' answer) in place of the
// stand-in sounds, the level Hermes names, and no subtitles of its own (a film that subtitles the scene itself).
export type VoiceOptions = { takes?: { said: Take; answer: Take }[]; level?: number; captions?: boolean };

// The voice film, into `out`: its WebM, where the desk is drawn in it, where its end card starts, and for each turn
// when the trader starts speaking and when Hermes' answer is sent (seconds into the WebM).
export async function voiceFilm(
  browser: Browser,
  out: string,
  { takes, level: named, captions = true }: VoiceOptions = {},
): Promise<{ file: string; start: number; scene: number; marks: { said: number; answered: number }[] }> {
  if (!existsSync(join(WEB_ROOT, 'index.html'))) throw new Error(`Interface absente de ${WEB_ROOT} : lance npm run build.`);
  mkdirSync(out, { recursive: true });
  // The simulated broker the demo engine runs on: its quotes move, the watchlist's with them.
  const broker = new FakeGateway();
  const pushes = createPushFeed();
  const voice = createDeskVoice((event) => pushes.push(STREAM_EVENT.voice, event));
  const desk = createDesk(openDatabase(':memory:'), broker, Date.now, { voice });
  // The first watchlist, as a simulated desk starts with it: the broker's own stocks.
  desk.watchlists.seed(FIRST_LIST, broker.instruments().map((i) => ({ symbol: i.symbol, currency: i.currency, primaryExchange: i.exchange })));
  const app = buildServer({ ...desk, allowedHosts: new Set(['127.0.0.1']), logger: false, webRoot: WEB_ROOT, pushes: pushes.feed });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const lastBar = (await broker.bars('NVDA', '15m')).at(-1)!;
  const last = lastBar.close;
  const tools = fakeServer();
  registerVoiceTools(tools.server, { voice, instruments: () => broker.instruments(), account: desk.account, watchlists: () => desk.watchlists.all(), lastPrice: async () => last });
  registerChartTools(tools.server, {
    drawings: desk.drawings,
    priceAlerts: desk.priceAlerts,
    instruments: () => broker.instruments(),
    lastPrice: async () => last,
    onDrawings: (symbol) => pushes.push(STREAM_EVENT.drawings, { symbol }),
    onPriceAlerts: (symbol) => pushes.push(STREAM_EVENT.priceAlerts, { symbol }),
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
      heard: say('T’as raison. Trace-le, et préviens-moi s’il y arrive', 'You’re right. Draw it, and tell me when it gets there'),
      answer: 4,
      act: async (page: Page) => {
        await tools.call('draw_on_chart', { symbol: 'NVDA', drawings: [{ tool: 'horizontalStraightLine', points: [{ time: parisDay(lastBar.time), price: level }] }] });
        await tools.call('set_price_alert', { symbol: 'NVDA', price: level, note: say('Clôture au-dessus : le rebond confirmé', 'A close above: the bounce confirmed') });
        await showSaid(page, say(`C’est fait : une ligne à ${level}, et une alerte quand le cours la touche.`, `Done: a line at ${level}, and an alert when the price reaches it.`), captions);
        await page.waitForTimeout(1_800);
        // The README's picture: the words heard, what he did, the level on the chart, under his voice.
        const shown = captions ? await page.locator('#showcase-caption').textContent() : null;
        await show(page, null);
        await page.screenshot({ path: join(out, `${STILL}.png`) });
        if (shown) await caption(page, shown, true);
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
    await returningTrader(page);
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
      await status.getByText(t('Hermes écoute')).waitFor();
      await page.waitForTimeout(800);
      const said = takes?.[i]?.said ?? { samples: voiceLike(each.speech, MIC_RATE, 150), rate: MIC_RATE };
      marks.push({ said: (Date.now() - born) / 1000, answered: NaN });
      await page.evaluate(
        ([samples, at]) => (window as unknown as { speak: (s: number[], r: number) => Promise<void> }).speak(samples, at),
        [[...said.samples], said.rate] as [number[], number],
      );
      await status.getByText(t('Hermes parle')).waitFor({ timeout: 15_000 });
      await each.act(page);
      await status.getByText(t('Hermes écoute')).waitFor({ timeout: 15_000 });
      await show(page, null);
      voice.end(session);
    }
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
    return { file, start, scene, marks };
  } finally {
    await context.close();
    await app.close();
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
