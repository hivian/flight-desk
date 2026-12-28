import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, preview, type PreviewServer, type ViteDevServer } from 'vite';
import { API } from '../../shared/api.ts';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const configFile = `${REPOSITORY}vite.config.ts`;
// A cache of its own: a server started here empties the repository's, and a page open on another one then misses the files
// it has not asked for yet (IB Gateway's window, black, 28 Dec. 2026).
const dir = mkdtempSync(join(tmpdir(), 'desk-web-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('development server of the page', () => {
  let server: ViteDevServer;
  let origin: string;

  beforeAll(async () => {
    server = await createServer({ configFile, cacheDir: join(dir, 'cache'), logLevel: 'silent', server: { port: 0, strictPort: false, host: '127.0.0.1' } });
    await server.listen();
    const address = server.httpServer!.address();
    if (address === null || typeof address === 'string') throw new Error('the server has no port');
    origin = `http://127.0.0.1:${address.port}`;
  }, 30_000);
  afterAll(() => server.close());

  const status = async (path: string) => (await fetch(`${origin}${path}`)).status;

  it("serves the page's sources, those it shares with the engine and its packages", async () => {
    expect(await status('/src/main.tsx')).toBe(200);
    expect(await status(`/@fs${REPOSITORY}shared/time.ts`)).toBe(200);
    expect(await status(`/@fs${REPOSITORY}node_modules/react/package.json?raw`)).toBe(200);
  });

  // package.json stands for data/ and gateway/secrets/, which a fresh clone does not hold.
  it.each(['package.json', 'package.json?raw', 'package.json?import&raw', 'engine/src/config.ts'])('refuses the rest of the repository: %s', async (file) => {
    expect(await status(`/@fs${REPOSITORY}${file}`)).toBe(403);
  });
});

// scripts/start-web.sh: the files as built, nothing on them that loads the page again when a phone cuts its link.
describe('the built page beside the engine', () => {
  let engine: Server;
  let server: PreviewServer;
  let origin: string;

  beforeAll(async () => {
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Flight Desk</title>');
    engine = createHttpServer((request, response) => response.end(`engine: ${request.url}`));
    engine.on('upgrade', (request, socket) => socket.end(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nx-asked: ${request.url}\r\n\r\n`));
    await new Promise<void>((listening) => engine.listen(0, '127.0.0.1', listening));
    vi.stubEnv('ENGINE_PORT', String((engine.address() as AddressInfo).port));
    vi.stubEnv('DESK_ALLOWED_HOSTS', 'desk.example.org');
    server = await preview({ configFile, logLevel: 'silent', build: { outDir: dir }, preview: { port: 0, host: '127.0.0.1' } });
    origin = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
  }, 30_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await server?.close();
    engine?.close();
  });

  it('is the page as built for any address, its calls passed to the engine', async () => {
    for (const path of ['/', '/src/main.tsx', '/@vite/client']) expect(await (await fetch(`${origin}${path}`)).text()).toBe('<!doctype html><title>Flight Desk</title>');
    expect(await (await fetch(`${origin}/api/session`)).text()).toBe('engine: /api/session');
  });

  it('passes IB Gateway’s window, a websocket, to the engine', async () => {
    const headers = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };
    const asked = await new Promise((resolve, reject) => {
      get(`${origin}${API.gatewayScreen}`, { headers }, (answer) => resolve(answer.resume().statusCode))
        .on('upgrade', (answer, socket) => (socket.destroy(), resolve(answer.headers['x-asked'])))
        .on('error', reject);
    });
    expect(asked).toBe(API.gatewayScreen);
  });

  it('answers the desk’s own host names and no other', async () => {
    // fetch does not let a test set the host.
    const asked = (host: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        get(`${origin}/`, { headers: { host } }, (answer) => resolve(answer.resume().statusCode)).on('error', reject);
      });
    expect(await asked('desk.example.org')).toBe(200);
    expect(await asked('elsewhere.example.org')).toBe(403);
  });
});
