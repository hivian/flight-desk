// The account on the page's screen, told with each of its writes: the engine takes no gesture on an order or a position from
// a page that shows another than its own.
export const ACCOUNT_HEADER = 'x-desk-account';

// The paths of the desk's API, shared by the engine that serves them and the page that calls them.
export const API = {
  // The account, the quotes, the news and the bars of the chart on screen (?symbol=&period=), on one stream for a page: a
  // browser holds six connections to the desk at most, across its tabs.
  liveStream: '/api/live/stream',
  instruments: '/api/instruments',
  watchlists: '/api/watchlists',
  limits: '/api/limits',
  limitChanges: '/api/limits/changes',
  symbols: '/api/symbols',
  fundamentals: '/api/fundamentals',
  // The crypto Fear & Greed Index, every day, oldest first.
  fearGreed: '/api/fear-greed',
  company: '/api/company',
  // POST: a page of rows for the filters; GET /metadata: the universe's countries and sectors; POST /indicators: the
  // indicators of the ISINs posted.
  bars: '/api/bars',
  orders: '/api/orders',
  // POST /api/positions/:symbol/close: the position closed at the market, its stop and target cancelled.
  positions: '/api/positions',
  logos: '/api/logos',
  trades: '/api/trades',
  // ?symbol=: that stock's orders at their execution price, held or not, oldest first.
  tradeFills: '/api/trades/fills',
  drawings: '/api/drawings',
  drawingsShown: '/api/drawings/shown',
  drawingSets: '/api/drawing-sets',
  priceAlerts: '/api/price-alerts',
  // The brokers' statements, by broker: /:broker (the report), /:broker/files, /:broker/files/:id, /:broker/operations.csv.
  statements: '/api/statements',
  rules: '/api/rules',
  coaching: '/api/coaching',
  // GET: how far the journal is read; PUT { seen }: read up to that note, never back.
  journalRead: '/api/coaching/read',
  session: '/api/session',
  // POST: the desk's account created from the browser, on a desk without one, while its window is open.
  setup: '/api/setup',
  deskAccount: '/api/desk-account',
  accountSwitch: '/api/account/switch',
  accountLogout: '/api/account/logout',
  // The live account's login window, then its id. POST: whether IBKR let the trader in; DELETE: closed. Neither opens the
  // account.
  liveLogin: '/api/account/live-login',
  gatewayScreen: '/api/ibkr/screen',
  gatewayScreenPassword: '/api/ibkr/screen/password',
  accountHistory: '/api/account-history',
  flexSettings: '/api/settings/flex',
  flexSync: '/api/settings/flex/sync',
  flexBackfill: '/api/settings/flex/backfill',
  hermesSettings: '/api/settings/hermes',
  // The optional data sources' keys (Alpaca, Eulerpool): GET their state, PUT a change; the keys never come back.
  dataSettings: '/api/settings/data',
  // The SMTP account the alerts are mailed with: GET, PUT, DELETE; POST …/test sends a mail to try it.
  mailSettings: '/api/settings/mail',
  webhookSettings: '/api/settings/webhook',
  mailTest: '/api/settings/mail/test',
  // The devices that take the desk's notifications: GET, POST the browser's subscription, DELETE …/:id.
  devices: '/api/settings/devices',
  // The desk run whole by Docker Compose: the IBKR login and Hermes' keys, given in the page (GET their state, PUT a change).
  stackSettings: '/api/settings/stack',
  stackIbkr: '/api/settings/stack/ibkr',
  stackHermes: '/api/settings/stack/hermes',
  // A turn of the spoken conversation with Hermes: the trader's words in, his voice out.
  voiceTurn: '/api/voice/turn',
  // Whether the voice is there: Hermes' key and both speech servers.
  voice: '/api/voice',
  mcpToken: '/api/settings/hermes/token',
  observation: '/api/observation',
  // The page's preferences kept by the engine, by key: /:key, read and replaced whole.
  prefs: '/api/prefs',
  analyses: '/api/analyses',
  // A stock's market context from the broker (?symbol=): shortable, implied volatility, relative strength, regime, implied move.
  marketContext: '/api/market-context',
  // IBKR's market scanner (?scan=&market=): the listings it ranks; POST /follow: one of them followed, to chart it.
  scanner: '/api/scanner',
  // The lab, where Hermes trades alone on the daily history: /runs, /runs/:id (state, bars, trades, equity, strategy,
  // notes, turns, drawings, play, pause, step), /symbols, /harvest.
  lab: '/api/lab',
} as const;
// Path of the MCP endpoint on its own listener, which Hermes' config names.
export const MCP_PATH = '/mcp';
// Beside it, where Hermes tells that a run of his is over (hermes/prompts/hooks).
export const RUN_ENDED_PATH = '/ended';
export const STREAM_EVENT = { account: 'account', bar: 'bar', quotes: 'quotes', news: 'news', fill: 'fill', alert: 'alert', priceAlert: 'priceAlert', analysis: 'analysis', drawings: 'drawings', priceAlerts: 'priceAlerts', voice: 'voice', note: 'note', journalRead: 'journalRead', beat: 'beat' } as const;
// How often the engine says it is there on the live stream: a proxy or a phone that changed network may hold a dead
// connection open without a word.
export const BEAT_MS = 15_000;
// The live account's login window asks every few seconds: silent for this long, it is gone (its tab closed, its phone put
// away) and no answer is a no.
export const LOGIN_SILENCE_MS = 120_000;
