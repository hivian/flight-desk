import type { FastifyInstance, FastifyReply } from 'fastify';
import { API } from '../../../shared/api.ts';
import { FORTUNEO_FILE_MAX, FortuneoFileInput, StatementBrokerParam, type FortuneoImport, type FortuneoReport, type StatementBroker } from '../../../shared/schemas.ts';
import { parsed } from '../http.ts';
import { fortuneoReport, operationsCsv, prepareImport } from './fortuneo-statement.ts';
import type { FortuneoStore } from './fortuneo-store.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

// A statement travels as JSON text: room for the file and its quoting.
const BODY_LIMIT = 2 * FORTUNEO_FILE_MAX;
type BrokerRoute = { Params: { broker: string; id?: string } };
const EXPECTED: Record<StatementBroker, string> = translated({
  fortuneo: msg("Fortuneo : attendu l'historique des opérations sur titres, ou celui des espèces"),
  degiro: msg('DeGiro : attendu les transactions, ou le relevé de compte'),
});

// The statements of a broker, Fortuneo or DeGiro: the report read from them, one imported, one taken out, every
// operation in one CSV.
export function registerFortuneoRoutes(app: FastifyInstance, { fortuneo, now }: { fortuneo: FortuneoStore; now: () => number }): void {
  const report = (broker: StatementBroker): FortuneoReport => fortuneoReport(fortuneo.all(broker), broker);
  const brokerOf = (params: BrokerRoute['Params'], reply: FastifyReply): StatementBroker | null => parsed(StatementBrokerParam, params.broker, reply);

  app.get<BrokerRoute>(`${API.statements}/:broker`, async (request, reply) => {
    const broker = brokerOf(request.params, reply);
    return broker ? report(broker) : reply;
  });

  app.get<BrokerRoute>(`${API.statements}/:broker/operations.csv`, async (request, reply) => {
    const broker = brokerOf(request.params, reply);
    if (!broker) return reply;
    const { name, body } = operationsCsv(fortuneo.all(broker), broker);
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`).send(body);
  });

  app.post<BrokerRoute>(`${API.statements}/:broker/files`, { bodyLimit: BODY_LIMIT }, async (request, reply): Promise<FortuneoImport | typeof reply> => {
    const broker = brokerOf(request.params, reply);
    if (!broker) return reply;
    const body = parsed(FortuneoFileInput, request.body, reply);
    if (!body) return reply;
    // Kept in the desk's format, and only when it brings an operation the desk does not have.
    const prepared = prepareImport(fortuneo.all(broker), body.content);
    if (!prepared) return reply.code(400).send({ error: t("{name} n'est pas un relevé ({expected}), ou l'export du poste.", { name: body.name, expected: EXPECTED[broker] }) });
    const added = prepared.fresh > 0 && fortuneo.add(broker, body.name, prepared.standard, now()).added;
    return reply.code(added ? 201 : 200).send({ added, report: report(broker) });
  });

  app.delete<BrokerRoute>(`${API.statements}/:broker/files/:id`, async (request, reply) => {
    const broker = brokerOf(request.params, reply);
    if (!broker) return reply;
    return fortuneo.remove(broker, request.params.id!) ? report(broker) : reply.code(404).send({ error: t('Relevé introuvable.') });
  });
}
