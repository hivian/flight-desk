import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { HermesSettingsChange, type HermesSettings } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import type { Desk } from '../desk.ts';
import { parsed } from '../http.ts';

const TOKEN_BYTES = 32;

// Hermes' settings of the Settings view: its MCP listener and token, its routes.
export function registerHermesRoutes(app: FastifyInstance, { hermes, mcp }: Pick<Desk, 'hermes' | 'mcp'>): void {
  // Secrets never travel back: the browser learns whether they are set, and sees a new MCP token once.
  const view = (): HermesSettings => {
    const { mcp: endpoint, reviews, analyses, trader } = hermes.current();
    const route = ({ enabled, url, secret }: typeof analyses) => ({ enabled, url, secretSet: secret !== null });
    return {
      mcp: { enabled: endpoint.enabled, host: endpoint.host, port: endpoint.port, tokenSet: endpoint.tokenHash !== null, status: mcp.status() },
      reviews: route(reviews),
      analyses: route(analyses),
      trader: route(trader),
    };
  };
  const reopen = () => mcp.apply(hermes.current().mcp);

  app.get(API.hermesSettings, async () => view());

  app.put(API.hermesSettings, async (request, reply) => {
    const body = parsed(HermesSettingsChange, request.body, reply);
    if (!body) return reply;
    const changed = hermes.change(body);
    if ('error' in changed) return reply.code(400).send({ error: changed.error });
    // Reopening drops Hermes' calls in flight: only when the listener itself changed.
    if (changed.mcpChanged) await reopen();
    return view();
  });

  app.post(API.mcpToken, async () => {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    hermes.setToken(token);
    await reopen();
    return { token, settings: view() };
  });

  app.delete(API.mcpToken, async () => {
    hermes.setToken(null);
    await reopen();
    return view();
  });
}
