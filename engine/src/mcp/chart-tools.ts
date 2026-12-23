import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { CloseUnit, PRICE_ALERT_NOTE_MAX, Ticker, type Instrument } from '../../../shared/schemas.ts';
import { CLOSE_UNIT_COPY } from '../../../shared/copy.ts';
import { t } from '../../../shared/i18n.ts';
import type { createDrawingStore } from '../drawings/drawing-store.ts';
import type { PriceAlertStore } from '../monitor/price-alerts.ts';
import { DRAWINGS_DESCRIPTION, DrawingInput, parseDrawings } from './analysis-tools.ts';
import { READ_ONLY, readable, refusal, WRITE_ONCE } from './common.ts';

const MAX_DRAWINGS = 12;
// At once on a stock, of those he makes to show what he says.
const MAX_SPOKEN = 4;
const MAX_ERASED = 50;
const REMOVES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

// What Hermes draws and poses on the chart outside an analysis, as the trader asks him or to show what he says: a few
// lines or levels on a stock, a price alert. The drawings land in the account's journal as the trader's own; the alerts in the lists',
// common to both accounts. Nothing here reaches orders.
export type ChartDesk = {
  drawings: ReturnType<typeof createDrawingStore>;
  priceAlerts: PriceAlertStore;
  // The stocks the desk follows: an alert waits on their quotes only.
  instruments: () => Instrument[];
  // The last price the desk knows of a stock, which tells the side an alert is reached from; null without bars.
  lastPrice: (symbol: string) => Promise<number | null>;
  // The pages told that the stock's drawings, or its alerts, changed.
  onDrawings: (symbol: string) => void;
  onPriceAlerts: (symbol: string) => void;
  // What was done, told to the page talking with Hermes, if one is.
  told?: (text: string) => void;
  now: () => number;
};

export function registerChartTools(server: McpServer, desk: ChartDesk): void {
  server.registerTool(
    'draw_on_chart',
    {
      description: `Draws on a stock's chart, outside an analysis, what the trader asks for, or, with illustrates, what you name in your answer: a level (horizontalStraightLine, or priceLine with its price written), a line between two points (segment, rayLine, straightLine), a zone (rect), an annotation (simpleAnnotation: text placed on the chart; a written note goes to record_coaching_note). The drawings show at once and stay as the trader's own: moved or removed on the chart, or by erase_drawings; those that illustrate leave when you draw the next ones. ${DRAWINGS_DESCRIPTION}`,
      inputSchema: {
        symbol: Ticker,
        drawings: z.array(DrawingInput).min(1).max(MAX_DRAWINGS),
        illustrates: z
          .boolean()
          .optional()
          .describe(`true for what you draw unasked, to show what you say: ${MAX_SPOKEN} at most, in place of the last ones you drew that way on the stock. Left out for what the trader asks for, which stays.`),
      },
      annotations: WRITE_ONCE,
    },
    async ({ symbol, drawings, illustrates = false }) => {
      if (illustrates && drawings.length > MAX_SPOKEN) return refusal(t('{max} tracés au plus pour illustrer une réponse.', { max: MAX_SPOKEN }));
      const built = parseDrawings(drawings, symbol);
      if ('error' in built) return refusal(built.error);
      const at = desk.now();
      if (illustrates) desk.drawings.clearSpoken(symbol);
      for (const drawing of built.drawings) desk.drawings.save(drawing, at, illustrates);
      desk.onDrawings(symbol);
      const count = built.drawings.length;
      desk.told?.(count === 1 ? t('Un tracé sur {symbol}.', { symbol }) : t('{count} tracés sur {symbol}.', { count, symbol }));
      return readable({ drawn: built.drawings.map(({ id, tool }) => ({ id, tool })) });
    },
  );

  server.registerTool(
    'erase_drawings',
    {
      description: "Takes drawings off a stock's chart, by id (get_drawings lists them with their tool and points): what Hermes drew and the trader no longer wants. An analysis' drawings are the trader's to keep or not: left alone unless asked.",
      inputSchema: { symbol: Ticker, ids: z.array(z.uuid()).min(1).max(MAX_ERASED) },
      annotations: REMOVES,
    },
    async ({ symbol, ids }) => {
      const own = new Set(desk.drawings.forSymbol(symbol).map((drawing) => drawing.id));
      const erased = ids.filter((id) => own.has(id));
      for (const id of erased) desk.drawings.remove(id);
      if (erased.length > 0) desk.onDrawings(symbol);
      return readable({ erased: erased.length, unknown: ids.length - erased.length });
    },
  );

  server.registerTool(
    'list_price_alerts',
    {
      description: 'The price alerts waiting, on every stock: the price, the side it is reached from (above: a rise to it; below: a fall), the note, and closeUnit, the unit whose bar must close beyond the price (null: a touch).',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => readable(desk.priceAlerts.waiting()),
  );

  server.registerTool(
    'set_price_alert',
    {
      description:
        "Poses a price alert on a stock the desk follows: reached, it is said on the page, and to the trader through the alert route when one is set. The side comes from the last price: set above it, the alert waits for a rise; below, for a fall. Without closeUnit, the first quote at the price reaches it, a wick through it too; with closeUnit (5m, 15m, 30m, 1h, 2h, 4h, 1D), only a bar of that unit closing beyond the price does, the regular session's (a daily close is the session's close, the extended hours apart): what « a close above 115 » means. A note says why it was posed.",
      inputSchema: { symbol: Ticker, price: z.number().positive(), closeUnit: CloseUnit.optional(), note: z.string().trim().max(PRICE_ALERT_NOTE_MAX).optional() },
      annotations: WRITE_ONCE,
    },
    async ({ symbol, price, closeUnit, note }) => {
      const stock = desk.instruments().find((instrument) => instrument.symbol === symbol);
      if (!stock) return refusal(t("{symbol} n'est pas suivie : ajoute-la à une watchlist.", { symbol }));
      const lastPrice = await desk.lastPrice(symbol);
      if (lastPrice === null) return refusal(t('Pas de cours connu sur {symbol} : le sens de l’alerte ne peut pas être fixé.', { symbol }));
      const at = desk.now();
      const alert = desk.priceAlerts.add({ symbol: stock.symbol, currency: stock.currency, primaryExchange: stock.exchange }, price, lastPrice, at, closeUnit ?? null);
      if (note) desk.priceAlerts.change(alert.id, price, lastPrice, at, { note });
      desk.onPriceAlerts(symbol);
      desk.told?.(closeUnit ? t('Alerte à la clôture {unit} posée sur {symbol} à {price}.', { unit: CLOSE_UNIT_COPY[closeUnit], symbol, price }) : t('Alerte posée sur {symbol} à {price}.', { symbol, price }));
      return readable({ ...alert, note: note || null, lastPrice });
    },
  );

  server.registerTool(
    'remove_price_alert',
    {
      description: 'Takes a waiting price alert off, by id (list_price_alerts).',
      inputSchema: { id: z.uuid() },
      annotations: REMOVES,
    },
    async ({ id }) => {
      const alert = desk.priceAlerts.waiting().find((waiting) => waiting.id === id);
      if (!alert || !desk.priceAlerts.remove(id)) return refusal(t('Alerte introuvable ou déjà déclenchée.'));
      desk.onPriceAlerts(alert.symbol);
      return readable({ removed: id, symbol: alert.symbol, price: alert.price });
    },
  );
}
