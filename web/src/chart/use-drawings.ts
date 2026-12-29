/* oxlint-disable react-hooks/rules-of-hooks -- the effect events (selectionChanged, undoable, edit*) are called by
   klinecharts' callbacks, registered from the effects that create the overlays: the chart fires them later. */
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { Chart as KChart, Coordinate, Overlay, OverlayCreate, Point } from 'klinecharts';
import { type Drawing, type DrawingTool, type DrawingDash } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { deleteJson, errorText, getJson, putJson } from '../api.ts';
import type { DrawingPrefs } from './chart-prefs.ts';
import { elliottLookOf, isElliott, type ElliottLook } from './elliott.ts';
import { fibKindOf, type FibKind } from './fib.ts';
import { lineLookOf, RECT_TOOL, rectLookOf, TEXT_LINE_TOOLS, VWAP_TOOL, vwapLookOf, type LineLook, type RectLook, type VwapLook } from './rect.ts';
import { CANDLE_PANE } from './theme.ts';
import { t } from '../../../shared/text.ts';
import { dashStyles, pointsOf, savedLookOf } from './drawing-look.ts';

const DRAWINGS_PREFIX = 'drawings:';
const drawingsGroup = (symbol: string) => `${DRAWINGS_PREFIX}${symbol}`;
const drawingUrl = (id: string) => `${API.drawings}/${encodeURIComponent(id)}`;
const symbolUrl = (symbol: string) => `${API.drawings}?symbol=${encodeURIComponent(symbol)}`;
// How far beyond a candle's high or low the weak magnet still catches a point: klinecharts' 8 px is too short to feel.
const WEAK_MAGNET_REACH_PX = 24;
// Drawings that carry a text the trader types once drawn, and again on a double click.
const TEXT_TOOLS: ReadonlySet<string> = new Set<DrawingTool>(['simpleAnnotation', 'simpleTag']);
const textOf = (overlay: Overlay) => (typeof overlay.extendData === 'string' ? overlay.extendData : null);
const SAVE_FAILED = 'Drawing not saved, it will not come back on reload';
// A copy pasted beside its original, which it would hide otherwise: this far right and down, in pixels.
const PASTE_OFFSET_PX = 24;
// The drawing copied (⌘C), kept across stocks, with where it stood on the screen: pasted on another stock at that same
// place, in that stock's own dates and prices (its prices would put it out of sight).
let copied: { drawing: Drawing; pixels: Partial<Coordinate>[] } | null = null;

const toPixels = (chart: KChart, points: Partial<Point>[], paneId: string) => chart.convertToPixel(points, { paneId }) as Partial<Coordinate>[];
const fromPixels = (chart: KChart, pixels: Partial<Coordinate>[], paneId: string, fallback: Drawing['points']): Drawing['points'] =>
  (chart.convertFromPixel(pixels, { paneId }) as Partial<Point>[]).map((p, i) =>
    p.timestamp !== undefined && p.value !== undefined ? { timestamp: p.timestamp, value: p.value } : fallback[i]!,
  );
const DELETE_FAILED = 'Drawing not deleted from the engine, it will come back on reload';

// The tree's fields of a drawing (its name, hidden, locked, its line), kept beside the overlays: klinecharts holds none
// of them but the line's style, which follows.
type Tree = Pick<Drawing, 'name' | 'hidden' | 'locked' | 'dash'>;
const treeOf = (tree: Tree | undefined): Tree => ({
  ...(tree?.name ? { name: tree.name } : {}),
  ...(tree?.hidden ? { hidden: true } : {}),
  ...(tree?.locked ? { locked: true } : {}),
  ...(tree?.dash ? { dash: tree.dash } : {}),
});

const drawingOf = (overlay: Overlay, symbol: string, tree?: Tree): Drawing => ({
  id: overlay.id,
  symbol,
  ...treeOf(tree),
  tool: overlay.name as DrawingTool,
  points: overlay.points.flatMap((p) => (p.timestamp !== undefined && p.value !== undefined ? [{ timestamp: p.timestamp, value: p.value }] : [])),
  text: textOf(overlay),
  ...(isElliott(overlay.name) ? { style: elliottLookOf(overlay.extendData) } : {}),
  ...(overlay.name === RECT_TOOL ? { style: rectLookOf(overlay.extendData) } : {}),
  ...(TEXT_LINE_TOOLS.has(overlay.name) ? { style: lineLookOf(overlay.extendData) } : {}),
  ...(overlay.name === VWAP_TOOL ? { style: vwapLookOf(overlay.extendData) } : {}),
  ...(overlay.paneId !== CANDLE_PANE ? { pane: overlay.paneId } : {}),
});

type Events = {
  onSelectionChange: (id: string, selected: boolean) => void;
  onEditText: (id: string, text: string) => void;
  onEditFib: (kind: FibKind) => void;
  onEditElliott: (id: string, look: ElliottLook, tool: string) => void;
  onEditRect: (id: string, look: RectLook, tool: string) => void;
  onEditLine: (id: string, look: LineLook, tool: string) => void;
  onEditVwap: (id: string, look: VwapLook, tool: string) => void;
  // What puts back each action done here (drawn, moved, deleted, cleared, retyped), for Cmd+Z.
  onUndoable: (undo: () => void) => void;
};

// Drawings live in the engine, per stock: they come back after a reload and on every device. A save or a deletion the
// engine did not take is said (`syncError`), until the next one goes through.
// `panes`: the indicators' panes on the chart, where the drawings made on them go back. `hiddenIds`: drawings kept but
// not shown (those of Hermes' analyses other than the one on the chart).
export function useDrawings(chart: KChart | null, symbol: string, prefs: DrawingPrefs, panes: readonly string[], hiddenIds: readonly string[], events: Events) {
  const [activeTool, setActiveTool] = useState<DrawingTool | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  // Bumped to ask the engine again: drawings written without the page (Hermes') come in.
  const [revision, setRevision] = useState(0);
  const sync = (request: Promise<unknown>, failed: string) =>
    request.then(
      () => setSyncError(null),
      (failure: unknown) => setSyncError(`${t('{label}:', { label: failed })} ${errorText(failure)}`),
    );
  // The stock's drawings as the engine holds them, for the object tree; the tree's fields by drawing, read as they save.
  const shown = useRef(symbol);
  const [list, setList] = useState<Drawing[]>([]);
  const tree = useRef(new Map<string, Tree>());
  const listed = (drawing: Drawing) => setList((current) => [...current.filter((d) => d.id !== drawing.id), drawing]);
  const unlisted = (ids: readonly string[]) => setList((current) => current.filter((d) => !ids.includes(d.id)));
  const save = (overlay: Overlay, drawingSymbol: string) => {
    const drawing = drawingOf(overlay, drawingSymbol, tree.current.get(overlay.id));
    if (drawingSymbol === shown.current) listed(drawing);
    return sync(putJson(drawingUrl(overlay.id), drawing), SAVE_FAILED);
  };
  const latest = useRef(prefs);
  const onChartPanes = useRef(panes);
  const kept = useRef(new Set(hiddenIds));
  useLayoutEffect(() => {
    latest.current = prefs;
    onChartPanes.current = panes;
    // Those of Hermes' that wait are in the list a render before the page hides them.
    kept.current = new Set([...hiddenIds, ...list.flatMap((drawing) => (drawing.waiting ? [drawing.id] : []))]);
  });
  const hiddenKey = hiddenIds.join();
  const treeKey = list.map((d) => `${d.id}:${d.hidden ? 'h' : ''}${d.locked ? 'l' : ''}`).join();
  const selectionChanged = useEffectEvent((id: string, selected: boolean) => events.onSelectionChange(id, selected));
  const editText = useEffectEvent((id: string, text: string) => events.onEditText(id, text));
  const editFib = useEffectEvent((kind: FibKind) => events.onEditFib(kind));
  const editElliott = useEffectEvent((id: string, look: ElliottLook, tool: string) => events.onEditElliott(id, look, tool));
  const editRect = useEffectEvent((id: string, look: RectLook, tool: string) => events.onEditRect(id, look, tool));
  const editLine = useEffectEvent((id: string, look: LineLook, tool: string) => events.onEditLine(id, look, tool));
  const editVwap = useEffectEvent((id: string, look: VwapLook, tool: string) => events.onEditVwap(id, look, tool));
  const undoable = useEffectEvent((undo: () => void) => events.onUndoable(undo));
  // Where each drawing was when grabbed: a move undone puts it back there.
  const grabbed = useRef(new Map<string, Overlay['points']>());
  // A Fibonacci drawing carries its tool's settings, read when it is drawn; an Elliott wave or a rectangle its own look,
  // a new one its tool's default, else its family's.
  const lookData = (tool: string, saved?: Drawing['style']) => {
    const kind = fibKindOf(tool);
    if (kind) return { extendData: latest.current.fib[kind] };
    if (saved) return savedLookOf(tool, saved);
    const { defaults } = latest.current;
    const fresh = <L,>(read: (data: unknown) => L, family: L) => (tool in defaults ? read(defaults[tool]) : family);
    if (isElliott(tool)) return { extendData: fresh(elliottLookOf, latest.current.elliott) };
    if (TEXT_LINE_TOOLS.has(tool)) return { extendData: fresh(lineLookOf, latest.current.line) };
    if (tool === VWAP_TOOL) return { extendData: fresh(vwapLookOf, latest.current.vwap) };
    return tool === RECT_TOOL ? { extendData: fresh(rectLookOf, latest.current.rect) } : {};
  };
  const { magnet, locked, hidden } = prefs;

  const editing = (drawingSymbol: string): Partial<OverlayCreate> => ({
    groupId: drawingsGroup(drawingSymbol),
    mode: latest.current.magnet,
    modeSensitivity: WEAK_MAGNET_REACH_PX,
    lock: latest.current.locked,
    onSelected: ({ overlay }) => selectionChanged(overlay.id, true),
    onDeselected: ({ overlay }) => selectionChanged(overlay.id, false),
    onRemoved: ({ overlay }) => selectionChanged(overlay.id, false),
    onPressedMoveStart: ({ overlay }) => void grabbed.current.set(overlay.id, overlay.points.map((point) => ({ ...point }))),
    onPressedMoveEnd: ({ overlay }) => {
      void save(overlay, drawingSymbol);
      const before = grabbed.current.get(overlay.id);
      grabbed.current.delete(overlay.id);
      if (before) undoable(() => movedBack(overlay.id, before, drawingSymbol));
    },
    onDoubleClick: ({ overlay }) => {
      if (TEXT_TOOLS.has(overlay.name)) editText(overlay.id, textOf(overlay) ?? '');
      const kind = fibKindOf(overlay.name);
      if (kind) editFib(kind);
      if (isElliott(overlay.name)) editElliott(overlay.id, elliottLookOf(overlay.extendData), overlay.name);
      if (overlay.name === RECT_TOOL) editRect(overlay.id, rectLookOf(overlay.extendData), overlay.name);
      if (TEXT_LINE_TOOLS.has(overlay.name)) editLine(overlay.id, lineLookOf(overlay.extendData), overlay.name);
      if (overlay.name === VWAP_TOOL) editVwap(overlay.id, vwapLookOf(overlay.extendData), overlay.name);
    },
  });

  useEffect(() => {
    if (!chart) return;
    const current = drawingsGroup(symbol);
    for (const overlay of chart.getOverlays()) {
      if (overlay.groupId.startsWith(DRAWINGS_PREFIX)) {
        const own = tree.current.get(overlay.id);
        chart.overrideOverlay({ id: overlay.id, visible: overlay.groupId === current && !hidden && !kept.current.has(overlay.id) && !own?.hidden, mode: magnet, lock: locked || !!own?.locked });
      }
    }
  }, [chart, symbol, magnet, locked, hidden, hiddenKey, treeKey]);

  // Settings changed: every Fibonacci drawing of the tool repaints with them.
  useEffect(() => {
    if (!chart) return;
    for (const overlay of chart.getOverlays()) {
      const kind = fibKindOf(overlay.name);
      if (kind && overlay.groupId.startsWith(DRAWINGS_PREFIX)) chart.overrideOverlay({ id: overlay.id, extendData: prefs.fib[kind] });
    }
  }, [chart, prefs.fib]);

  useEffect(() => {
    if (!chart) return;
    shown.current = symbol;
    setActiveTool(null);
  }, [chart, symbol]);

  // The stock's drawings from the engine, each on its pane once that pane is on the chart (klinecharts would put one
  // whose pane is missing on the price's, out of sight): asked again when the stock or the panes change, those already
  // drawn left as they are. A chart made again (the theme changed) holds none: all are drawn again.
  const panesKey = panes.join();
  // A saved drawing as the chart draws it: its tool, points, text, look, dash and pane.
  const overlayOf = (drawing: Drawing) => ({
    ...editing(drawing.symbol),
    id: drawing.id,
    name: drawing.tool,
    points: pointsOf(drawing),
    extendData: drawing.text ?? undefined,
    ...lookData(drawing.tool, drawing.style),
    ...(drawing.dash ? { styles: dashStyles(drawing.dash) } : {}),
    ...(drawing.pane ? { paneId: drawing.pane } : {}),
  });
  useEffect(() => {
    if (!chart) return;
    const onChart = new Set(panesKey.split(','));
    getJson<Drawing[]>(symbolUrl(symbol)).then(
      (saved) => {
        setList(saved);
        // The engine is the record: what it no longer has (a set replaced by another) leaves the chart.
        const stillThere = new Set(saved.map((drawing) => drawing.id));
        for (const overlay of chart.getOverlays({ groupId: drawingsGroup(symbol) })) if (!stillThere.has(overlay.id)) chart.removeOverlay({ id: overlay.id });
        for (const drawing of saved) {
          tree.current.set(drawing.id, treeOf(drawing));
          if (chart.getOverlays({ id: drawing.id }).length > 0 || (drawing.pane && !onChart.has(drawing.pane))) continue;
          chart.createOverlay({
            ...overlayOf(drawing),
            visible: shown.current === symbol && !latest.current.hidden && !kept.current.has(drawing.id) && !drawing.hidden && !drawing.waiting,
            lock: latest.current.locked || !!drawing.locked,
          });
        }
      },
      // Not drawn: the next stock or pane change asks again.
      () => undefined,
    );
  }, [chart, symbol, panesKey, revision]);

  // Undoing: a drawing put back where it was, drawn again as it was saved, taken off again, or given its text back.
  const movedBack = (id: string, points: Overlay['points'], drawingSymbol: string) => {
    const overlay = chart?.getOverlays({ id })[0];
    if (!overlay) return;
    chart?.overrideOverlay({ id, points });
    void save({ ...overlay, points }, drawingSymbol);
  };
  const drawnAgain = (saved: Drawing[]) => {
    for (const drawing of saved) {
      tree.current.set(drawing.id, treeOf(drawing));
      if (drawing.symbol === shown.current) listed(drawing);
      chart?.createOverlay(overlayOf(drawing));
      void sync(putJson(drawingUrl(drawing.id), drawing), SAVE_FAILED);
    }
  };
  const takenOff = (id: string) => {
    chart?.removeOverlay({ id });
    unlisted([id]);
    void sync(deleteJson(drawingUrl(id)), DELETE_FAILED);
  };
  // A tree field changed: the drawing saved again with it, the overlay following (its visibility, its lock).
  const retree = (id: string, patch: Partial<Tree>) => {
    const overlay = chart?.getOverlays({ id })[0];
    if (!overlay) return;
    tree.current.set(id, { ...tree.current.get(id), ...patch });
    void save(overlay, symbol);
  };
  const retyped = (id: string, text: string) => {
    const overlay = chart?.getOverlays({ id })[0];
    if (!overlay) return;
    chart?.overrideOverlay({ id, extendData: text });
    void save({ ...overlay, extendData: text }, symbol);
  };

  useEffect(() => {
    if (!chart || !activeTool) return;
    let finished = false;
    const id = chart.createOverlay({
      ...editing(symbol),
      id: crypto.randomUUID(),
      name: activeTool,
      ...lookData(activeTool),
      onDrawEnd: ({ overlay }) => {
        finished = true;
        setActiveTool(null);
        void save(overlay, symbol);
        undoable(() => takenOff(overlay.id));
        if (TEXT_TOOLS.has(overlay.name)) editText(overlay.id, textOf(overlay) ?? '');
      },
    });
    // Escape before the drawing is done lets the tool go, a point already placed with it, as on TradingView; taken, it
    // leaves the voice open.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || finished) return;
      event.preventDefault();
      setActiveTool(null);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (!finished && typeof id === 'string') chart.removeOverlay({ id });
    };
  }, [chart, activeTool, symbol]);

  return {
    activeTool,
    syncError,
    toggleTool: (tool: DrawingTool) => setActiveTool((current) => (current === tool ? null : tool)),
    reload: () => setRevision((current) => current + 1),
    // The stock's drawings, for the object tree.
    list,
    // Taken off the chart only: the engine deleted them already.
    drop: (ids: readonly string[]) => {
      for (const id of ids) chart?.removeOverlay({ id });
      unlisted(ids);
    },
    clear: () => {
      const cleared = (chart?.getOverlays({ groupId: drawingsGroup(symbol) }) ?? []).map((overlay) => drawingOf(overlay, symbol, tree.current.get(overlay.id)));
      chart?.removeOverlay({ groupId: drawingsGroup(symbol) });
      setList([]);
      void sync(deleteJson(symbolUrl(symbol)), DELETE_FAILED);
      if (cleared.length > 0) events.onUndoable(() => drawnAgain(cleared));
    },
    setText: (id: string, text: string) => {
      const overlay = chart?.getOverlays({ id })[0];
      if (!overlay) return;
      const before = textOf(overlay) ?? '';
      retyped(id, text);
      if (before !== text) events.onUndoable(() => retyped(id, before));
    },
    // An Elliott wave or a rectangle in a new look, saved at once.
    restyle: (id: string, look: ElliottLook | RectLook | LineLook | VwapLook) => {
      const overlay = chart?.getOverlays({ id })[0];
      if (!overlay) return;
      chart?.overrideOverlay({ id, extendData: look });
      void save({ ...overlay, extendData: look }, symbol);
    },
    // ⌘C: the drawing kept to be pasted, here or on another stock. False when there is none to copy.
    copy: (id: string) => {
      const overlay = chart?.getOverlays({ id })[0];
      if (!overlay || !chart) return false;
      copied = { drawing: drawingOf(overlay, symbol, tree.current.get(overlay.id)), pixels: toPixels(chart, overlay.points, overlay.paneId) };
      return true;
    },
    // ⌘V: a new drawing like the copied one on the stock shown: beside the original when it is there, else where the
    // original stood on the screen; on its pane if the chart has it, the price's otherwise. False when nothing was copied.
    paste: () => {
      if (!chart || !copied) return false;
      const { pane: from, ...copy } = copied.drawing;
      const pane = from && onChartPanes.current.includes(from) ? from : undefined;
      const paneId = pane ?? CANDLE_PANE;
      const beside = copy.symbol === symbol && chart.getOverlays({ id: copy.id }).length > 0;
      const pixels = beside
        ? toPixels(chart, copy.points, paneId).map((c) => ({ x: (c.x ?? 0) + PASTE_OFFSET_PX, y: (c.y ?? 0) + PASTE_OFFSET_PX }))
        : copied.pixels;
      const drawing: Drawing = { ...copy, id: crypto.randomUUID(), symbol, points: fromPixels(chart, pixels, paneId, copy.points), ...(pane ? { pane } : {}) };
      drawnAgain([drawing]);
      events.onUndoable(() => takenOff(drawing.id));
      return true;
    },
    remove: (id: string) => {
      const overlay = chart?.getOverlays({ id })[0];
      const was = drawingOf(overlay ?? ({} as Overlay), symbol, tree.current.get(id));
      takenOff(id);
      if (overlay) events.onUndoable(() => drawnAgain([{ ...was, id }]));
    },
    // The object tree's actions: a drawing hidden or shown, locked or freed, named, brought into view.
    setHidden: (id: string, hidden: boolean) => retree(id, { hidden }),
    setLocked: (id: string, locked: boolean) => retree(id, { locked }),
    // Its line plain, dashed or dotted: drawn so at once, kept with it.
    setDash: (id: string, dash: DrawingDash) => {
      chart?.overrideOverlay({ id, styles: dashStyles(dash) });
      const was = tree.current.get(id)?.dash ?? 'solid';
      retree(id, { dash: dash === 'solid' ? undefined : dash });
      if (was !== dash) events.onUndoable(() => {
        chart?.overrideOverlay({ id, styles: dashStyles(was) });
        retree(id, { dash: was === 'solid' ? undefined : was });
      });
    },
    rename: (id: string, name: string) => retree(id, { name: name.trim() || undefined }),
    focus: (id: string) => {
      const overlay = chart?.getOverlays({ id })[0];
      const at = overlay?.points[0]?.timestamp;
      if (at !== undefined) chart?.scrollToTimestamp(at, 200);
    },
  };
}
