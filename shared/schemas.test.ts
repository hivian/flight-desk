import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { DrawingSetInput, FlexChange, HermesSettingsChange, LimitChange, MailSettingsChange, OrderChange, SimpleOrderRequest, Trail } from './schemas.ts';

// What the trader reads when a form is refused: each field wrong says what it expects.
const mail = { host: 'smtp.example.com', port: 587, user: 'moi', password: 'secret', from: 'desk@example.com', to: 'me@example.com' };
const route = { enabled: false, url: null };
const hermes = { mcpEnabled: true, mcpHost: '127.0.0.1', mcpPort: 8655, reviews: route };
const order = { kind: 'simple', clientOrderId: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff', mode: 'paper', symbol: 'AIR', action: 'BUY', orderType: 'LMT', price: 150, qty: 10 };
const limit = { kind: 'TRADE_RISK_PCT', value: 1, reason: 'I cut down after three losses.' };

const refused: [string, z.ZodType, unknown, RegExp][] = [
  ['a trailing distance of zero', Trail, { unit: 'amount', value: 0 }, /A trailing stop’s distance must be positive\./],
  ['a trailing stop of 100%', Trail, { unit: 'percent', value: 100 }, /A trailing stop in % must stay under 100%\./],
  ['an order without a quantity', SimpleOrderRequest, { ...order, qty: 0 }, /A quantity is needed\./],
  ['a price of zero', OrderChange, { price: 0 }, /A price must be positive\./],
  ['a drawing set without a name', DrawingSetInput, { name: ' ', symbol: 'AIR', lastPrice: null }, /Give the drawing set a name\./],
  ['a drawing set with a name too long', DrawingSetInput, { name: 'x'.repeat(500), symbol: 'AIR', lastPrice: null }, /Name too long: .* characters at most\./],
  ['a limit changed without saying why', LimitChange, { ...limit, reason: '' }, /Write why/],
  ['a risk past the whole account', LimitChange, { ...limit, value: 500 }, /cannot go past 100%/],
  ['a reason too long', LimitChange, { ...limit, reason: 'x'.repeat(100_000) }, /The reason exceeds/],
  ['a Flex query that is no number', FlexChange, { queryId: 'abc' }, /The Flex query id is a number\./],
  ['a Flex token with a space', FlexChange, { queryId: '123456', token: '12345.67890' }, /Flex token/],
  ['a Hermes route that is no address', HermesSettingsChange, { ...hermes, reviews: { enabled: true, url: 'hermes' } }, /Invalid webhook address\./],
  ['a route secret too short', HermesSettingsChange, { ...hermes, reviews: { ...route, secret: 'short' } }, /at least 16 characters/],
  ['a port the system keeps', HermesSettingsChange, { ...hermes, mcpPort: 80 }, /between 1024 and 65535/],
  ['a port past the last', HermesSettingsChange, { ...hermes, mcpPort: 70_000 }, /between 1024 and 65535/],
  ['Hermes listening on every interface', HermesSettingsChange, { ...hermes, mcpHost: '0.0.0.0' }, /Pick a specific address: 0\.0\.0\.0 would open the desk to the whole network\./],
  ['Hermes at a name', HermesSettingsChange, { ...hermes, mcpHost: 'desk.example' }, /An IPv4 address is expected, for example .*\./],
  ['a mail server with a path', MailSettingsChange, { ...mail, host: 'smtp.example.com/x' }, /SMTP server/],
  ['a mail port that is a word', MailSettingsChange, { ...mail, port: 'x' }, /587 or 465/],
  // A line break would add a header to every mail the desk sends.
  ['a mail login on two lines', MailSettingsChange, { ...mail, user: 'me\nBcc: x@example.com' }, /On a single line/],
  ['a sender that is no address', MailSettingsChange, { ...mail, from: 'desk' }, /The sender: an email address\./],
  ['a recipient that is no address', MailSettingsChange, { ...mail, to: 'moi' }, /The recipient: an email address\./],
];

describe('the forms of the desk', () => {
  it.each([[MailSettingsChange, mail], [HermesSettingsChange, hermes], [SimpleOrderRequest, order], [LimitChange, limit], [FlexChange, { queryId: '123456' }], [DrawingSetInput, { name: 'Channel', symbol: 'AIR', lastPrice: 150 }]] as [z.ZodType, unknown][])(
    'take what is filled in right',
    (schema, input) => {
      expect(schema.safeParse(input).error).toBeUndefined();
    },
  );

  it.each(refused)('refuse %s, saying why', (_what, schema, input, said) => {
    expect(schema.safeParse(input).error?.issues.map((issue) => issue.message).join(' ')).toMatch(said);
  });
});
