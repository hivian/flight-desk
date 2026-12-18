import { readFileSync } from 'node:fs';
import { messageOf } from '../../shared/errors.ts';
import { readEngineConfig } from './config.ts';
import { openDatabase } from './db/database.ts';
import { createHermesSettings } from './settings/hermes-settings.ts';

// Sets the desk's Hermes settings from the machine's terminal, without the desk running, in the databases of the
// three accounts at once: the MCP listener's host and port, its token (read on standard input, as the password is, so
// that it lands nowhere), and the routes Hermes' setup created. setup.sh runs it once hermes/setup.sh printed the
// routes' secrets; a route given without its secret keeps the one stored.
//   printf '%s' "$token" | npm run -s set-hermes -- --mcp-host 172.30.0.1 --alerts URL SECRET --reviews URL SECRET --analyses URL SECRET --trader URL SECRET
const ROUTES = ['alerts', 'reviews', 'analyses', 'trader'] as const;
type RouteName = (typeof ROUTES)[number];

function parse(args: string[]) {
  const routes: Partial<Record<RouteName, { url: string; secret: string | null }>> = {};
  let mcpHost = '127.0.0.1';
  let mcpPort = 8652;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === '--mcp-host') mcpHost = args[++i] ?? mcpHost;
    else if (flag === '--mcp-port') mcpPort = Number(args[++i]);
    else if (flag.startsWith('--') && (ROUTES as readonly string[]).includes(flag.slice(2))) {
      const url = args[++i];
      if (!url) throw new Error(`${flag} takes the route's URL, then its secret.`);
      const secret = args[i + 1] && !args[i + 1]!.startsWith('--') ? args[++i]! : null;
      routes[flag.slice(2) as RouteName] = { url, secret };
    } else throw new Error(`Unknown argument ${flag}.`);
  }
  if (!Number.isInteger(mcpPort)) throw new Error('--mcp-port takes a number.');
  return { mcpHost, mcpPort, routes };
}

try {
  const { mcpHost, mcpPort, routes } = parse(process.argv.slice(2));
  const token = process.stdin.isTTY ? '' : readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  const config = readEngineConfig(process.env);
  for (const path of [config.dbPath, config.liveDbPath, config.simDbPath]) {
    const db = openDatabase(path);
    const hermes = createHermesSettings(db, Date.now);
    const stored = hermes.current();
    const route = (name: RouteName) => {
      const given = routes[name];
      if (!given) return { enabled: stored[name].enabled, url: stored[name].url };
      return given.secret === null ? { enabled: true, url: given.url } : { enabled: true, url: given.url, secret: given.secret };
    };
    const outcome = hermes.change({ mcpEnabled: true, mcpHost, mcpPort, alerts: route('alerts'), reviews: route('reviews'), analyses: route('analyses'), trader: route('trader') });
    if ('error' in outcome) throw new Error(outcome.error);
    if (token) hermes.setToken(token);
    db.close();
    console.log(`${path}: MCP ${mcpHost}:${mcpPort}${token ? ', token set' : ''}${Object.keys(routes).length ? `, routes ${Object.keys(routes).join(', ')}` : ''}.`);
  }
} catch (failure) {
  console.error(messageOf(failure));
  process.exit(1);
}
