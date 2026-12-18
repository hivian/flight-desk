import type { FastifyInstance } from 'fastify';
import { FlexChange, type AccountHistory } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { parsed } from '../http.ts';
import type { AccountHistoryStore } from './account-history.ts';
import { t } from '../../../shared/i18n.ts';

// The account's value day by day, and the Flex settings of the Réglages view.
export function registerAccountHistoryRoutes(app: FastifyInstance, history: AccountHistoryStore): void {
  app.get(API.accountHistory, async (): Promise<AccountHistory> => ({ days: history.days(), flex: history.status() }));
  app.get(API.flexSettings, async () => history.status());
  // Saved, then fetched at once: the view learns straight away whether IBKR accepts the token and the query.
  app.put(API.flexSettings, async (request, reply) => {
    const body = parsed(FlexChange, request.body, reply);
    if (!body) return reply;
    if (!body.token && !history.status().configured) return reply.code(400).send({ error: t('Donne le jeton du Flex Web Service.') });
    history.configure(body);
    return history.sync();
  });
  app.post(API.flexSync, async () => history.sync());
  // The years before the history kept: a statement every 20 s, a minute or two for a few years.
  app.post(API.flexBackfill, async () => history.backfill());
}
