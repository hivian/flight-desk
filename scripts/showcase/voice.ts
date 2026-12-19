/// <reference lib="dom" />
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { t } from '../../shared/i18n.ts';
import { THEME_STORAGE_KEY } from '../../web/src/theme.ts';
import { LANGUAGE_STORAGE_KEY } from '../../web/src/language.ts';
import { returningTrader } from '../../engine/src/browser-fixtures.ts';
import { openDatabase } from '../../engine/src/db/database.ts';
import { createDesk } from '../../engine/src/desk.ts';
import { createPushFeed } from '../../engine/src/http.ts';
import { fakeServer } from '../../engine/src/mcp/fake-mcp-server.ts';
import { registerVoiceTools } from '../../engine/src/mcp/voice-tools.ts';
import { buildServer } from '../../engine/src/server.ts';
import { ScriptedBroker } from '../../engine/src/test-fixtures.ts';
import { createDeskVoice } from '../../engine/src/voice/desk-voice.ts';
import { caption, endCard, say, SHOWCASE_LANG, toMp4, VIEWPORT } from './capture.ts';

// npm run showcase:voice [folder]: the desk driven by voice, as a silent film and a picture. The bar listens, shows the
// words heard, Hermes thinks, then answers aloud while he works the desk. A replay on a desk of its own (simulated
// broker): the words heard and his tools are given here, as the engine and Hermes would give them in a real turn, and
// both voices are stand-in sounds for the bars to draw, the film having none. Needs the page built (npm run build).
const ROOT = resolve(import.meta.dirname, '../..');
const WEB_ROOT = join(ROOT, 'dist/web');
const OUT = resolve(process.argv[2] ?? join(ROOT, 'showcase'));
const FILM = 'flight-desk-voice';
const STILL = '19-voix';
const MIC_RATE = 48_000;
const VOICE_RATE = 24_000;
// How long Hermes thinks before his first word, then how long each of his answers lasts.
const THINK_MS = 1_400;
const SETTLE_MS = 1_500;

// A voice for the bars to draw: a pitch and its harmonics, in syllables, with a breath now and then.
function voiceLike(seconds: number, rate: number, pitch: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const at = i / rate;
    phase += (2 * Math.PI * pitch * (1 + 0.08 * Math.sin(2 * Math.PI * 0.7 * at))) / rate;
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 3.2 * at + Math.sin(2 * Math.PI * 0.9 * at))) ** 0.5;
    const breath = Math.sin(2 * Math.PI * 0.35 * at) > -0.85 ? 1 : 0;
    let wave = 0;
    for (let h = 1; h <= 6; h++) wave += Math.sin(h * phase) / h;
    out[i] = 0.3 * syllable * breath * wave;
  }
  return out;
}
const pcm16 = (samples: Float32Array) => Buffer.from(Int16Array.from(samples, (s) => Math.round(s * 32_767)).buffer);

if (!existsSync(join(WEB_ROOT, 'index.html'))) throw new Error(`Interface absente de ${WEB_ROOT} : lance npm run build.`);
mkdirSync(OUT, { recursive: true });

const broker = new ScriptedBroker({ now: Date.now });
const pushes = createPushFeed();
const voice = createDeskVoice((event) => pushes.push(STREAM_EVENT.voice, event));
const desk = createDesk(openDatabase(':memory:'), broker, Date.now, { voice });
const app = buildServer({ ...desk, allowedHosts: new Set(['127.0.0.1']), logger: false, webRoot: WEB_ROOT, pushes: pushes.feed });
const url = await app.listen({ host: '127.0.0.1', port: 0 });
const last = (await broker.bars('NVDA', '15m')).at(-1)!.close;
const tools = fakeServer();
registerVoiceTools(tools.server, { voice, instruments: () => broker.instruments(), account: desk.account, watchlists: () => desk.watchlists.all(), lastPrice: async () => last });
// A plan around the last price, as the trader would say it.
const entry = Math.round(last);
const [stop, target] = [Math.round(entry * 0.965), Math.round(entry * 1.11)];

// What the trader says, what the engine heard of it, and what Hermes does on the desk while he answers.
const turns = [
  {
    speech: 2.6,
    heard: say('Mets Nvidia en quinze minutes avec le RSI', 'Show me Nvidia on fifteen minutes with the RSI'),
    answer: 5,
    caption: say('Hermes répond à voix haute, et pilote le desk', 'Hermes answers aloud, and drives the desk'),
    act: async (page: Page) => {
      await tools.call('show_on_desk', { symbol: 'NVDA', period: '15m' });
      await page.waitForTimeout(1_200);
      await tools.call('set_indicators', { add: ['RSI'] });
    },
  },
  {
    speech: 2.4,
    heard: say(`Achète-le à ${entry}, stop ${stop}, objectif ${target}`, `Buy it at ${entry}, stop ${stop}, target ${target}`),
    answer: 5.5,
    caption: say('Il prépare l’ordre. Tu l’envoies.', 'He prepares the order. You send it.'),
    act: async (page: Page) => {
      await tools.call('prepare_order', { symbol: 'NVDA', side: 'buy', entry, stop, target });
      await page.waitForTimeout(1_800);
      // The README's picture: the words heard, what he did, the plan and the ticket, under his voice.
      await caption(page, null);
      await page.screenshot({ path: join(OUT, `${STILL}.png`) });
      await caption(page, turns[1]!.caption);
    },
  },
];

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const context = await browser.newContext({ viewport: VIEWPORT, recordVideo: { dir: OUT, size: VIEWPORT } });
  const page = await context.newPage();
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
        speak: (samples: number[]) =>
          new Promise((done) => {
            const buffer = mic.createBuffer(1, samples.length, rate);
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
    await route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'x-audio-rate': String(VOICE_RATE) }, body: pcm16(voiceLike(now.answer, VOICE_RATE, 105)) });
  });
  const opened = Date.now();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: t('Achat'), exact: true }).waitFor();
  const drawnAfter = (Date.now() - opened) / 1000;
  await page.waitForTimeout(SETTLE_MS);
  await page.mouse.move(VIEWPORT.width - 10, VIEWPORT.height - 10);

  await caption(page, say('⌘E, et tu parles à ton desk', '⌘E, and talk to your desk'));
  await page.waitForTimeout(1_500);
  await page.keyboard.press('ControlOrMeta+e');
  const status = page.locator('[role=status][data-session]');
  for (const each of turns) {
    await status.getByText(t('Hermes écoute')).waitFor();
    await page.waitForTimeout(800);
    await page.evaluate((samples) => (window as unknown as { speak: (s: number[]) => Promise<void> }).speak(samples), [...voiceLike(each.speech, MIC_RATE, 150)]);
    await status.getByText(t('Hermes parle')).waitFor({ timeout: 15_000 });
    await caption(page, each.caption);
    await each.act(page);
    await status.getByText(t('Hermes écoute')).waitFor({ timeout: 15_000 });
    voice.end(session);
  }
  await caption(page, say('Rien ne part sans toi', 'Nothing leaves without you'));
  await page.waitForTimeout(2_500);
  await caption(page, null);
  await endCard(page, {
    title: 'Flight Desk',
    tagline: say('Parle à ton desk de trading', 'Talk to your trading desk'),
    link: 'github.com/hivian/flight-desk',
  });
  await page.waitForTimeout(4_000);

  const video = page.video()!;
  await context.close();
  const webm = join(OUT, `${FILM}.webm`);
  renameSync(await video.path(), webm);
  console.log(`Prêt dans ${OUT} : ${toMp4(webm, drawnAfter)} et ${STILL}.png`);
} finally {
  await browser.close();
  await app.close();
}
