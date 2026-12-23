import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { messageOf } from '../../../shared/errors.ts';
import { HermesSettingsChange, type HermesSettings } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import type { Desk } from '../desk.ts';
import { BEHIND_FAILED, parsed } from '../http.ts';
import { titled } from '../monitor/alerts.ts';
import { hermesNotifier } from '../monitor/hermes.ts';
import { t } from '../../../shared/i18n.ts';

const TOKEN_BYTES = 32;

// Hermes' settings of the Réglages view: its MCP listener and token, its alert and coaching routes.
export function registerHermesRoutes(app: FastifyInstance, { hermes, mcp, now }: Pick<Desk, 'hermes' | 'mcp' | 'now'>): void {
  // Secrets never travel back: the browser learns whether they are set, and sees a new MCP token once.
  const view = (): HermesSettings => {
    const { mcp: endpoint, alerts, reviews, analyses, trader } = hermes.current();
    const route = ({ enabled, url, secret }: typeof alerts) => ({ enabled, url, secretSet: secret !== null });
    return {
      mcp: { enabled: endpoint.enabled, host: endpoint.host, port: endpoint.port, tokenSet: endpoint.tokenHash !== null, status: mcp.status() },
      alerts: route(alerts),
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

  // One message on the alert route as saved, to see it reach Discord.
  app.post(API.testAlert, async (_request, reply) => {
    const target = hermes.alertTarget();
    if (!target) return reply.code(409).send({ error: t('Active le webhook des alertes et enregistre-le avant de l’essayer.') });
    const at = now();
    try {
      await hermesNotifier(target, () => at)({ key: `test:${at}`, message: titled(t('Alerte d’essai'), t('Le poste joint Hermes : les alertes arriveront ici.')) });
    } catch (failure) {
      return reply.code(BEHIND_FAILED).send({ error: t('Hermes n’a pas reçu l’alerte : {error}.', { error: messageOf(failure) }) });
    }
    return reply.code(204).send();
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
