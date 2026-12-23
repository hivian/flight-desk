import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { DrawingSetInput, FlexChange, HermesSettingsChange, LimitChange, MailSettingsChange, OrderChange, SimpleOrderRequest, Trail } from './schemas.ts';

// What the trader reads when a form is refused: each field wrong says what it expects.
const mail = { host: 'smtp.exemple.com', port: 587, user: 'moi', password: 'secret', from: 'desk@exemple.com', to: 'moi@exemple.com' };
const route = { enabled: false, url: null };
const hermes = { mcpEnabled: true, mcpHost: '127.0.0.1', mcpPort: 8655, alerts: route, reviews: route };
const order = { kind: 'simple', clientOrderId: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff', mode: 'paper', symbol: 'AIR', action: 'BUY', orderType: 'LMT', price: 150, qty: 10 };
const limit = { kind: 'TRADE_RISK_PCT', value: 1, reason: 'Je réduis après trois pertes.' };

const refused: [string, z.ZodType, unknown, RegExp][] = [
  ['a trailing distance of zero', Trail, { unit: 'amount', value: 0 }, /distance d’un stop suiveur doit être positive/],
  ['a trailing stop of 100 %', Trail, { unit: 'percent', value: 100 }, /sous 100 %/],
  ['an order without a quantity', SimpleOrderRequest, { ...order, qty: 0 }, /Il faut une quantité/],
  ['a price of zero', OrderChange, { price: 0 }, /prix doit être positif/],
  ['a drawing set without a name', DrawingSetInput, { name: ' ', symbol: 'AIR', lastPrice: null }, /Donne un nom au jeu de tracés/],
  ['a drawing set with a name too long', DrawingSetInput, { name: 'x'.repeat(500), symbol: 'AIR', lastPrice: null }, /Nom trop long/],
  ['a limit changed without saying why', LimitChange, { ...limit, reason: '' }, /Écris pourquoi/],
  ['a reason too long', LimitChange, { ...limit, reason: 'x'.repeat(100_000) }, /Le motif dépasse/],
  ['a Flex query that is no number', FlexChange, { queryId: 'abc' }, /requête Flex est un nombre/],
  ['a Flex token with a space', FlexChange, { queryId: '123456', token: '12345 67890' }, /jeton Flex/],
  ['a Hermes route that is no address', HermesSettingsChange, { ...hermes, alerts: { enabled: true, url: 'hermes' } }, /Adresse du webhook invalide/],
  ['a route secret too short', HermesSettingsChange, { ...hermes, alerts: { ...route, secret: 'court' } }, /au moins 16 caractères/],
  ['a port the system keeps', HermesSettingsChange, { ...hermes, mcpPort: 80 }, /entre 1024 et 65535/],
  ['a port past the last', HermesSettingsChange, { ...hermes, mcpPort: 70_000 }, /entre 1024 et 65535/],
  ['Hermes listening on every interface', HermesSettingsChange, { ...hermes, mcpHost: '0.0.0.0' }, /ouvrirait le poste à tout le réseau/],
  ['Hermes at a name', HermesSettingsChange, { ...hermes, mcpHost: 'desk.example' }, /Adresse IPv4 attendue/],
  ['a mail server with a path', MailSettingsChange, { ...mail, host: 'smtp.exemple.com/x' }, /serveur SMTP/],
  ['a mail port that is a word', MailSettingsChange, { ...mail, port: 'x' }, /587 ou 465/],
  // A line break would add a header to every mail the desk sends.
  ['a mail login on two lines', MailSettingsChange, { ...mail, user: 'moi\r\nBcc: x@exemple.com' }, /Sur une seule ligne/],
  ['a sender that is no address', MailSettingsChange, { ...mail, from: 'desk' }, /L’expéditeur : une adresse mail/],
  ['a recipient that is no address', MailSettingsChange, { ...mail, to: 'moi' }, /Le destinataire : une adresse mail/],
];

describe('the forms of the desk', () => {
  it.each([[MailSettingsChange, mail], [HermesSettingsChange, hermes], [SimpleOrderRequest, order], [LimitChange, limit], [FlexChange, { queryId: '123456' }], [DrawingSetInput, { name: 'Canal', symbol: 'AIR', lastPrice: 150 }]] as [z.ZodType, unknown][])(
    'take what is filled in right',
    (schema, input) => {
      expect(schema.safeParse(input).error).toBeUndefined();
    },
  );

  it.each(refused)('refuse %s, saying why', (_what, schema, input, said) => {
    expect(schema.safeParse(input).error?.issues.map((issue) => issue.message).join(' ')).toMatch(said);
  });
});
