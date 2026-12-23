import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));

describe('development server of the page', () => {
  let server: ViteDevServer;
  let origin: string;

  beforeAll(async () => {
    server = await createServer({ configFile: `${REPOSITORY}vite.config.ts`, logLevel: 'silent', server: { port: 0, strictPort: false, host: '127.0.0.1' } });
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
