import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { json } from 'node:stream/consumers';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { type McpStatus } from '../../../shared/schemas.ts';
import { MCP_PATH, RUN_ENDED_PATH } from '../../../shared/api.ts';
import type { McpEndpoint } from '../settings/hermes-settings.ts';
import { registerAnalysisTools, type AnalysisDesk } from './analysis-tools.ts';
import { registerChartTools, type ChartDesk } from './chart-tools.ts';
import { registerDeskTools, type DeskReader } from './desk-tools.ts';
import { registerLabTools, type LabDesk } from './lab-tools.ts';
import { registerVoiceTools, type VoiceDesk } from './voice-tools.ts';
import { t, language } from '../../../shared/i18n.ts';

const BEARER = /^Bearer (.+)$/;
const SERVER_INFO = { name: 'flight-desk', version: '1.0.0' };
const INSTRUCTIONS =
  "Flight Desk, the trader's desk on an IBKR account, paper or live (get_account says which). Read its trades, decisions and account; record verdicts and coaching notes. Answer the trader's chart analyses: read bars, any indicator and the drawings, record the analysis with its drawings. It never places, changes or cancels an order on the account: in a conversation at the desk it may prepare one in the trader's ticket (prepare_*), which the trader sends himself.";
const LAB_INSTRUCTIONS = ' The lab_* tools are a replay on the real daily history, on a ledger of their own: there, and only there, you trade yourself, within the limits set.';

// The desk's language, for a client that reads a server's instructions. Hermes does not show them to his model: he
// reads it in the tools' answers (`language` in get_account and get_analysis_request).
const LANGUAGE_NOTE = {
  fr: "The desk is in French: write to the trader in French, with tu, a decimal comma and a space before %, € and $.",
  en: 'The desk is in English: write to the trader in English.',
} as const;

type ListenerDeps = {
  desk: DeskReader;
  // The chart analyses' tools; absent in the tests of the other tools.
  analysis?: AnalysisDesk;
  // The lab's tools, where Hermes trades alone on the replayed history; absent while the lab is off.
  lab?: LabDesk;
  // The chart's tools: drawings and price alerts outside an analysis; absent in the tests of the other tools.
  chart?: ChartDesk;
  // The desk driven by voice: the screen of the page in conversation; absent in the tests of the other tools.
  voice?: VoiceDesk;
  // Hermes' run on one of the desk's requests is over, with his last words: an analysis still waiting then will get no answer.
  onRunEnded?: (delivery: string, said: string) => void;
  tokenMatches: (token: string) => boolean;
  tokenSet: () => boolean;
  now: () => number;
  onError: (failure: unknown) => void;
};

const RunEnded = z.object({ delivery: z.string().min(1).max(200), said: z.string().max(1000) });

const send = (res: ServerResponse, status: number, error: string) => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error }));
};

// Its own listener, apart from the desk's API: the order routes do not exist here, whatever the token allows.
// Stateless: each request gets a fresh server, nothing kept between Hermes' calls.
export function createMcpListener({ desk, analysis, lab, chart, voice, onRunEnded, tokenMatches, tokenSet, now, onError }: ListenerDeps) {
  let server: Server | null = null;
  // Where the server listens, to leave it be when asked the same again.
  let bound: Pick<McpEndpoint, 'host' | 'port'> | null = null;
  let status: McpStatus = { state: 'off', error: null, lastCallAt: null };
  // One change of the listener at a time: two at once would race for the port.
  let applying: Promise<unknown> = Promise.resolve();

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? '/', 'http://desk').pathname;
    if (path !== MCP_PATH && path !== RUN_ENDED_PATH) return send(res, 404, 'Not found');
    const token = BEARER.exec(req.headers.authorization ?? '')?.[1];
    if (!token || !tokenMatches(token)) return send(res, 401, t('Jeton MCP refusé.'));
    status = { ...status, lastCallAt: now() };
    if (path === RUN_ENDED_PATH) {
      const ended = RunEnded.safeParse(await json(req).catch(() => null));
      if (!ended.success) return send(res, 400, 'Bad request');
      onRunEnded?.(ended.data.delivery, ended.data.said);
      res.writeHead(204).end();
      return;
    }
    const mcp = new McpServer(SERVER_INFO, { instructions: `${INSTRUCTIONS}${lab ? LAB_INSTRUCTIONS : ''} ${LANGUAGE_NOTE[language()]}` });
    registerDeskTools(mcp, desk);
    if (analysis) registerAnalysisTools(mcp, analysis);
    if (lab) registerLabTools(mcp, lab);
    if (chart) registerChartTools(mcp, chart);
    if (voice) registerVoiceTools(mcp, voice);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  }

  const shut = () =>
    new Promise<void>((resolve) => {
      if (!server) return resolve();
      server.close(() => resolve());
      server.closeAllConnections();
      server = null;
      bound = null;
    });

  async function open({ enabled, host, port }: McpEndpoint): Promise<McpStatus> {
    // Already listening there, a token set: left as it is, and Hermes' connection with it (a reopen drops it, and a
    // routed profile of Hermes does not get it back). The token is checked live: a new one needs no reopen.
    if (server && enabled && tokenSet() && bound?.host === host && bound.port === port) return status;
    await shut();
    if (!enabled || !tokenSet()) {
      status = { ...status, state: 'off', error: enabled ? t('Génère un jeton pour ouvrir la connexion.') : null };
      return status;
    }
    const next = createServer((req, res) => {
      handle(req, res).catch((failure: unknown) => {
        onError(failure);
        if (!res.headersSent) send(res, 500, t('Erreur interne du serveur MCP.'));
      });
    });
    status = await new Promise<McpStatus>((resolve) => {
      next.once('error', (failure) => resolve({ ...status, state: 'error', error: t('Écoute impossible sur {host}:{port} : {error}', { host, port, error: failure.message }) }));
      next.listen(port, host, () => resolve({ ...status, state: 'listening', error: null }));
    });
    if (status.state === 'listening') {
      server = next;
      bound = { host, port };
    }
    return status;
  }

  // After the changes already asked for: a close never lands between an apply's shut and its listen.
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const next = applying.then(change);
    applying = next.catch(() => undefined);
    return next;
  };

  return {
    status: (): McpStatus => status,
    // Listens as the settings say, or stops. Without a token there is nothing to accept, so it stays off.
    apply: (endpoint: McpEndpoint): Promise<McpStatus> => inTurn(() => open(endpoint)),
    close: (): Promise<void> => inTurn(shut),
  };
}

