import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setDeskPassword } from '../../engine/src/settings/desk-auth.ts';
import { architecturePicture, DEMO_PASSWORD, film, launch, stills } from './capture.ts';
import { FLEX_SYNC_HOURS } from '../../shared/schemas.ts';
import { seedAnalysis, seedDemo, seedLab } from './seed.ts';
import { writeMusic } from './music.ts';

// npm run showcase [dossier] : a throwaway demo engine (simulated broker, seeded trades) and web server, the pictures and
// the film shot on them (an MP4 with a pad of music, through the machine's ffmpeg or the project's), the showcase page as index.html beside them and the
// architecture's picture cut from it. Nothing touches data/ nor the engines already running.

// The page as it is published (a fragment the host wraps), wrapped here to open on its own.
const pageOf = (fragment: string) =>
  `<!doctype html>\n<html lang="fr">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n</head>\n<body>\n${fragment}\n</body>\n</html>\n`;

// The project's own ffmpeg (ffmpeg-static), a path or null where it has no build for the machine.
const ffmpegStatic = createRequire(import.meta.url)('ffmpeg-static') as string | null;
const ROOT = resolve(import.meta.dirname, '../..');
const OUT = resolve(process.argv[2] ?? join(ROOT, 'showcase'));
const READY_MS = 60_000;
const POLL_MS = 500;

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

async function ready(url: string, child: ChildProcess, log: string) {
  const until = Date.now() + READY_MS;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Processus arrêté avant d'être prêt, voir ${log}`);
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await new Promise((wait) => setTimeout(wait, POLL_MS));
  }
  throw new Error(`${url} ne répond pas après ${READY_MS / 1000} s, voir ${log}`);
}

// What the throwaway servers keep of the shell's environment: enough to run, nothing of the desk's own settings (its
// Hermes routes, host, gateway screen), which a demo must never pick up.
const KEPT_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'TERM'];
const keptEnv = () => Object.fromEntries(KEPT_ENV.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]!]])));

function start(command: string, args: string[], env: Record<string, string>, log: string): ChildProcess {
  const child = spawn(command, args, { cwd: ROOT, env: { ...keptEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const file = createWriteStream(log);
  child.stdout!.pipe(file);
  child.stderr!.pipe(file);
  return child;
}

const works = (command: string, args: string[]) => {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

// The film from the app drawn on, as an MP4 that QuickTime reads, a quiet pad under it, fading at both ends. The
// machine's ffmpeg, or the project's own (ffmpeg-static) when it has none.
function toMp4(webm: string, start: number, seconds: number): string {
  const ffmpeg = works('ffmpeg', ['-version']) ? 'ffmpeg' : ffmpegStatic;
  if (!ffmpeg) {
    console.warn('Pas de ffmpeg : la vidéo reste en WebM, sans musique.');
    return webm;
  }
  const music = join(OUT, 'music.wav');
  writeMusic(music, seconds + 10);
  const mp4 = webm.replace(/\.webm$/, '.mp4');
  execFileSync(
    ffmpeg,
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', String(start), '-i', webm, '-i', music,
      '-map', '0:v', '-map', '1:a', '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'slow',
      '-c:a', 'aac', '-b:a', '96k', '-af', `afade=t=in:d=2,afade=t=out:st=${Math.max(0, seconds - 3).toFixed(1)}:d=3`,
      '-movflags', '+faststart', mp4,
    ],
    { stdio: 'inherit' },
  );
  rmSync(webm);
  rmSync(music);
  return mp4;
}

const work = mkdtempSync(join(tmpdir(), 'flight-desk-showcase-'));
const children: ChildProcess[] = [];
try {
  mkdirSync(OUT, { recursive: true });
  seedDemo(join(work, 'desk.db'));
  seedLab(join(work, 'desk-lab.db'));
  seedAnalysis(join(work, 'desk-lists.db'), Date.now(), process.env.SHOWCASE_LANG === 'en' ? 'en' : 'fr');
  // Its own password, for the login screen to open the film and the gallery.
  setDeskPassword(join(work, 'desk-auth.json'), DEMO_PASSWORD);
  const enginePort = await freePort();
  const webPort = await freePort();
  const engineLog = join(work, 'engine.log');
  const webLog = join(work, 'web.log');
  const engine = start(
    process.execPath,
    ['engine/src/main.ts'],
    {
      DESK_BROKER: 'fake',
      ENGINE_PORT: String(enginePort),
      DESK_DB_PATH: join(work, 'desk.db'),
      DESK_LIVE_DB_PATH: join(work, 'desk-live.db'),
      DESK_LISTS_PATH: join(work, 'desk-lists.db'),
      DESK_LAB_DB_PATH: join(work, 'desk-lab.db'),
      DESK_AUTH_PATH: join(work, 'desk-auth.json'),
    },
    engineLog,
  );
  children.push(engine);
  await ready(`http://127.0.0.1:${enginePort}/api/session`, engine, engineLog);
  const web = start(join(ROOT, 'node_modules/.bin/vite'), ['--port', String(webPort), '--strictPort'], { ENGINE_PORT: String(enginePort) }, webLog);
  children.push(web);
  const url = `http://localhost:${webPort}/`;
  await ready(url, web, webLog);

  const browser = await launch();
  try {
    console.log('Captures…');
    await stills(browser, url, OUT);
    console.log('Vidéo…');
    const { file, start: drawnAt, seconds } = await film(browser, url, OUT);
    const video = basename(toMp4(file, drawnAt, seconds));
    const index = join(OUT, 'index.html');
    // The page leaves to the run its film's name, the engine's Flex pace and the app's logo.
    const page = readFileSync(join(import.meta.dirname, 'page.html'), 'utf8')
      .replaceAll('{{film}}', video)
      .replaceAll('{{flexHours}}', String(FLEX_SYNC_HOURS))
      .replaceAll('{{logo}}', readFileSync(join(ROOT, 'web/public/logo.svg'), 'utf8'));
    writeFileSync(index, pageOf(page));
    await architecturePicture(browser, index, join(OUT, '00-architecture.png'));
    console.log(`Prêt dans ${OUT} : index.html, ${video} et les captures.`);
  } finally {
    await browser.close();
  }
} finally {
  for (const child of children) child.kill();
  rmSync(work, { recursive: true, force: true });
}
