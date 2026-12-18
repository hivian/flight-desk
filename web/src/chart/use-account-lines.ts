import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useIncognito } from '../incognito.ts';
import type { Chart as KChart, Coordinate, Overlay } from 'klinecharts';
import { snapToTick, tickRule } from '../../../shared/risk.ts';
import type { Account, Instrument, PriceAlert } from '../../../shared/schemas.ts';
import type { Tokens } from '../tokens.ts';
import { LINE_BUTTON } from './account-line-overlay.ts';
import { ACCOUNT_LINE_OVERLAY, accountLines, type AccountLineData, type OrderPreview, type PreviewLeg } from './account-lines.ts';
import { CANDLE_PANE } from './theme.ts';

// The group of the account's lines on the chart: the position, the desk orders, the ticket's previews.
export const ACCOUNT_LINES_GROUP = 'account';
const GROUP = ACCOUNT_LINES_GROUP;
// Above the plan and the drawings: klinecharts gives a click, a drag or a double click to the topmost overlay under it,
// and an order's line, its chips and its edit come before the plan's box they may cross.
// Above the trade tool's box and the drawings: an order line takes the press wherever it crosses them.
// The very top, and fixed there: klinecharts lifts the overlay under the pointer to MAX_SAFE_INTEGER, so a drawing
// crossed on the way to a line would otherwise sit over it and take its press. At equal levels the sort is stable,
// and the lines, sorted last before the lift, stay last.
const ABOVE_PLAN = Number.MAX_SAFE_INTEGER;
// A line dropped this close to another of its kind is merged with it rather than moved.
const MERGE_PX = 6;

type AccountLinesOptions = {
  instrument: Instrument;
  account: Account | null;
  lastPrice: number | null;
  orderDrafts: Readonly<Record<string, number>>;
  onOrderDrag: (orderId: string, price: number) => void;
  // The order being written and its stop and target ticked, their lines dragged: their prices follow the drag.
  previews: readonly OrderPreview[];
  onPreviewDrag: (leg: PreviewLeg, price: number) => void;
  // A dragged order's price sent to the broker, or put back; the position closed.
  onOrderConfirm: (orderId: string, price: number) => void;
  onOrderDiscard: (orderId: string) => void;
  onClosePosition: () => void;
  // A desk order's line double-clicked: its price and quantity to edit.
  onOrderEdit: (orderId: string) => void;
  onOrderCancel: (orderId: string) => void;
  // A desk order's line dropped on another of its kind: the two to make one.
  onOrderMerge: (fromId: string, intoId: string) => void;
  // The price alerts waiting, their lines dragged to a new price or removed by their button.
  alerts: readonly PriceAlert[];
  onAlertMove: (alertId: string, price: number) => void;
  onAlertRemove: (alertId: string) => void;
  // A price alert's line double-clicked: its price and note to set.
  onAlertEdit: (alertId: string) => void;
};

export function useAccountLines(
  chart: KChart | null,
  tokens: Tokens | null,
  dataset: string | null,
  { instrument, account, lastPrice, orderDrafts, onOrderDrag, previews, onPreviewDrag, onOrderConfirm, onOrderDiscard, onClosePosition, onOrderEdit, onOrderCancel, onOrderMerge, alerts, onAlertMove, onAlertRemove, onAlertEdit }: AccountLinesOptions,
) {
  const tickOf = useMemo(() => tickRule(instrument), [instrument]);
  // While a line is held, account updates must not put it back under the cursor's feet.
  const dragging = useRef<string | null>(null);
  const draggedTo = (overlay: Overlay) => {
    const value = overlay.points[0]?.value;
    return value !== undefined && value > 0 ? snapToTick(value, tickOf) : null;
  };
  const moving = useEffectEvent((overlay: Overlay) => {
    const price = draggedTo(overlay);
    const { preview } = overlay.extendData as AccountLineData;
    if (preview && price !== null) onPreviewDrag(preview, price);
  });
  // The desk order of the same kind whose line the dropped one landed on, within a few pixels.
  const landedOn = (dragged: Overlay, data: AccountLineData): string | null => {
    const value = dragged.points[0]?.value;
    if (!chart || value === undefined) return null;
    const yOf = (price: number) => (chart.convertToPixel([{ value: price }], { paneId: CANDLE_PANE }) as Partial<Coordinate>[])[0]?.y;
    const y = yOf(value);
    if (y === undefined) return null;
    for (const other of chart.getOverlays({ groupId: GROUP })) {
      const line = other.extendData as AccountLineData;
      if (other.id === dragged.id || !line.orderId || !line.editable || line.preview || line.kind !== data.kind) continue;
      const otherY = yOf(line.price);
      if (otherY !== undefined && Math.abs(otherY - y) <= MERGE_PX) return line.orderId;
    }
    return null;
  };
  const dropped = useEffectEvent((overlay: Overlay) => {
    dragging.current = null;
    const data = overlay.extendData as AccountLineData;
    const price = draggedTo(overlay);
    if (price === null) return;
    if (data.preview) return onPreviewDrag(data.preview, price);
    if (data.alertId) return onAlertMove(data.alertId, price);
    if (!data.orderId) return;
    const onto = data.kind === 'stop' || data.kind === 'target' ? landedOn(overlay, data) : null;
    if (onto) {
      // Back at its own price while the merge is asked.
      const timestamp = overlay.points[0]?.timestamp;
      if (chart && timestamp !== undefined) chart.overrideOverlay({ id: overlay.id, points: [{ timestamp, value: data.price }] });
      onOrderMerge(data.orderId, onto);
      return;
    }
    onOrderDrag(data.orderId, price);
  });
  const edited = useEffectEvent((overlay: Overlay) => {
    const { orderId, editable, preview, alertId } = overlay.extendData as AccountLineData;
    if (alertId) onAlertEdit(alertId);
    if (orderId && editable && !preview) onOrderEdit(orderId);
  });
  const clicked = useEffectEvent((overlay: Overlay, key: string | undefined) => {
    const { orderId, price, alertId } = overlay.extendData as AccountLineData;
    if (key === LINE_BUTTON.remove && alertId) onAlertRemove(alertId);
    if (key === LINE_BUTTON.confirm && orderId) onOrderConfirm(orderId, price);
    if (key === LINE_BUTTON.discard && orderId) onOrderDiscard(orderId);
    if (key === LINE_BUTTON.close) onClosePosition();
    if (key === LINE_BUTTON.cancel && orderId) onOrderCancel(orderId);
  });

  // The amounts' mask read by the lines' labels as they are built: built again when it turns.
  const incognito = useIncognito();
  useEffect(() => {
    if (!chart || !tokens) return;
    const anchor = chart.getDataList().at(-1)?.timestamp;
    const wanted =
      account && anchor !== undefined
        ? accountLines({ symbol: instrument.symbol, account, lastPrice, tickOf, drafts: orderDrafts, previews, alerts }).map((line) => ({
            id: `${GROUP}:${line.id}`,
            points: [{ timestamp: anchor, value: line.price }],
            lock: !line.editable,
            extendData: { ...line, tokens } satisfies AccountLineData,
          }))
        : [];
    const ids = new Set(wanted.map((line) => line.id));
    for (const overlay of chart.getOverlays({ groupId: GROUP })) {
      if (!ids.has(overlay.id)) chart.removeOverlay({ id: overlay.id });
    }
    for (const line of wanted) {
      if (line.id === dragging.current) continue;
      if (chart.getOverlays({ id: line.id }).length > 0) chart.overrideOverlay(line);
      else
        chart.createOverlay({
          ...line,
          groupId: GROUP,
          name: ACCOUNT_LINE_OVERLAY,
          zLevel: ABOVE_PLAN,
          fixedZLevel: true,
          onPressedMoveStart: ({ overlay }) => {
            dragging.current = overlay.id;
          },
          onPressedMoving: ({ overlay }) => moving(overlay),
          onPressedMoveEnd: ({ overlay }) => dropped(overlay),
          onClick: ({ overlay, figure }) => clicked(overlay, figure?.key),
          onDoubleClick: ({ overlay }) => edited(overlay),
        });
    }
  }, [chart, tokens, dataset, instrument.symbol, tickOf, account, lastPrice, orderDrafts, previews, alerts, incognito]);
}
