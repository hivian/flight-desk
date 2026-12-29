import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readEngineConfig } from './engine/src/config.ts';

// The .env read as the engine reads it: its DESK_ALLOWED_HOSTS let the page in under those names too (the Cloudflare
// tunnel's), the engine checking them in turn.
const engine = readEngineConfig({ ...loadEnv('', process.cwd(), ''), ...process.env });

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5180,
    strictPort: true,
    allowedHosts: engine.extraAllowedHosts,
    // Only the page's own sources, from web/: by default Vite serves any file of the repository, data/ and
    // gateway/secrets/ included, to whoever reaches this port.
    fs: { allow: ['.', '../shared', '../node_modules'] },
    proxy: {
      '/api': {
        target: `http://${engine.host}:${engine.port}`,
        // IB Gateway's window comes through a websocket of the API.
        ws: true,
        // An answer the engine cuts short is cut on the page too: Vite leaves it open, the page then takes an engine
        // that stopped for a quiet one.
        configure: (proxy) => void proxy.on('proxyRes', (answer, _request, response) => answer.on('close', () => answer.complete || response.destroy())),
      },
    },
  },
  build: { outDir: '../dist/web', emptyOutDir: true },
  // The desk in Paris: its zone is TZ's (shared/time.ts), the e2e browser's too (browser-fixtures.ts).
  // Four tiers, told apart by the file's name: unit (pure logic, *.test.ts), integration (a real database, disk, socket,
  // server or the simulated broker, *.int.test.ts), e2e (Chromium against the engine and the simulated broker,
  // *.e2e.test.ts) and paper (real orders on the IBKR demo account, *.paper.test.ts). The last two run only when asked.
  test: {
    root: '.',
    env: { TZ: 'Europe/Paris' },
    projects: [
      // The page's hooks and views (*.test.tsx) render in jsdom, the engine stubbed: unit tests too.
      { extends: true, test: { name: 'unit', include: ['{shared,engine,web}/**/*.test.{ts,tsx}'], exclude: ['**/node_modules/**', '**/*.{int,e2e,paper}.test.ts'], setupFiles: ['web/src/test-setup.ts'] } },
      { extends: true, test: { name: 'integration', include: ['{shared,engine,web}/**/*.int.test.ts'] } },
      // On CI's shared runners a browser test is played once more before it fails: a real fault fails twice, and the
      // screenshot of each failure (E2E_FAILURES) stays with the run.
      // ponytail: one retry hides a timing fault that strikes rarely; drop it once a flaky test is understood.
      // expect.poll waits as long as the page's own steps do (STEP_TIMEOUT_MS): vitest's one second is short on a busy machine.
      { extends: true, test: { name: 'e2e', include: ['engine/**/*.e2e.test.ts'], setupFiles: ['engine/src/e2e-clock.ts'], expect: { poll: { timeout: 10_000 } }, retry: process.env.CI ? 1 : 0 } },
      { extends: true, test: { name: 'paper', include: ['engine/**/*.paper.test.ts'] } },
    ],
  },
});
