import { getFigureClass, registerFigure, type Coordinate, type RectAttrs, type RectStyle } from 'klinecharts';

type Attrs = RectAttrs | RectAttrs[];
type Style = Partial<RectStyle>;

// klinecharts 10.1 skips the outline of a filled rectangle too narrow or too flat to hold it, so zoomed out a white
// candle lost its black edge. Such a rectangle is painted in its outline's colour instead, as TradingView does.
let registered = false;
export function registerThinRects(): void {
  const Rect = getFigureClass<Attrs, Style>('rect');
  if (registered || !Rect) return;
  registered = true;
  // One of klinecharts' own rectangles, set again for each figure: drawing and hit tests happen one at a time.
  type Reusable = { setAttrs: (attrs: Attrs) => Reusable; setStyles: (styles: Style) => Reusable; draw: (ctx: CanvasRenderingContext2D) => void; checkEventOn: (c: Coordinate) => boolean };
  const rect = new Rect({ name: 'rect', attrs: [], styles: {} }) as unknown as Reusable;
  const original = (attrs: Attrs, styles: Style) => rect.setAttrs(attrs).setStyles(styles);
  registerFigure<Attrs, Style>({
    name: 'rect',
    checkEventOn: (coordinate: Coordinate, attrs, styles) => original(attrs, styles).checkEventOn(coordinate),
    draw: (ctx, attrs, styles) => {
      original(attrs, styles).draw(ctx);
      const border = styles.borderSize ?? 1;
      if (styles.style !== 'stroke_fill' || border <= 0 || !styles.borderColor || styles.borderColor === 'transparent') return;
      ctx.fillStyle = styles.borderColor;
      for (const { x, y, width, height } of [attrs].flat()) {
        if (width <= border * 2 || height <= border * 2) ctx.fillRect(x, y, width, height);
      }
    },
  });
}
