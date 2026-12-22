import { useEffect, useRef } from 'react';

// Behind the login, a display at rest, after the synthetic vision of modern cockpits: a few stars twinkling in the night
// sky, a plane crossing it far away from time to time with its trail behind, and three smoothed price lines in layers for
// the terrain, the far ones dim and slow, the near one bright with its last price pulsing.
// Still for those who ask the system for less motion.
const BACKDROP = {
  // Stars per 10 000 square pixels of the upper half of the screen.
  stars: 0.35,
  step: 16,
  // Where the near line stops, its last price marked there, its level dashed to the edge.
  now: 0.8,
  layers: [
    { base: 0.6, swing: 0.05, speed: 5, alpha: 0.14, width: 1 },
    { base: 0.7, swing: 0.06, speed: 9, alpha: 0.24, width: 1.2 },
    { base: 0.82, swing: 0.07, speed: 15, alpha: 0.62, width: 1.8 },
  ],
  cyan: [82, 211, 234],
  // How strongly a line is pulled back to its height at each step, and how far it wanders, as a share of its swing.
  pull: 0.06,
  wander: 0.6,
  // The upper share of the screen the stars fill, thinning towards its bottom.
  sky: 0.55,
  twinkleMs: 1600,
  pulseMs: 450,
  // A frame late by more than this, the tab having been hidden, moves the lines no further.
  maxFrameMs: 100,
  // Drawn about 30 times a second: the lines move a few pixels a second, more frames show nothing more.
  frameMs: 33,
  // The plane: the first a moment after the screen comes up, the next ones after a rest of `everyMs` or up to twice that;
  // it takes `crossMs` from edge to edge, climbing by up to `climb` of the screen's height, and its trail thins out over
  // `trailMs` as it widens.
  plane: { firstMs: 2_500, everyMs: 14_000, crossMs: 34_000, from: 0.12, to: 0.34, climb: 0.1, trailMs: 15_000, alpha: 0.5 },
  // The near line's glow: the same path, wider and faint, under it.
  glow: { width: 6, alpha: 0.18 },
};
type Layer = { points: number[]; offset: number };
// A crossing: when it starts, its heights as shares of the screen's at each edge, and which way it flies.
type Flight = { start: number; from: number; to: number; right: boolean };
// Half the plane's outline seen from above, nose to the right, in pixels.
const PLANE: readonly [number, number][] = [[6, 0], [4.5, 0.7], [1.2, 0.8], [-1.8, 5], [-3, 5], [-1.4, 0.8], [-4.2, 0.7], [-5.6, 2.2], [-6.3, 2.2], [-5.6, 0]];
const rgba = ([r, g, b]: number[], alpha: number) => `rgb(${r} ${g} ${b} / ${alpha})`;

export function Backdrop() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let width = 0;
    let height = 0;
    let layers: Layer[] = [];
    let stars: { x: number; y: number; r: number; glow: number; phase: number }[] = [];
    // A walk pulled back to its layer's height, under the name and the password.
    const next = (prev: number, i: number) => {
      const { base, swing } = BACKDROP.layers[i]!;
      return prev + (height * base - prev) * BACKDROP.pull + (Math.random() - 0.5) * height * swing * BACKDROP.wander;
    };
    const star = () => ({
      x: Math.random() * width,
      // Fewer stars towards the horizon.
      y: Math.random() ** 1.6 * height * BACKDROP.sky,
      r: 0.9 + Math.random() * 0.5,
      glow: 0.6 + Math.random() * 0.35,
      phase: Math.random() * Math.PI * 2,
    });
    let flight: Flight = { start: performance.now() + BACKDROP.plane.firstMs, from: 0.3, to: 0.2, right: true };
    const nextFlight = (now: number): Flight => {
      const { everyMs, from, to, climb } = BACKDROP.plane;
      const height = from + Math.random() * (to - from);
      return { start: now + everyMs * (1 + Math.random()), from: height, to: height - Math.random() * climb, right: Math.random() < 0.5 };
    };
    // Its trail first, in short lengths in two threads, wider and fainter with their age; then the plane,
    // a speck of light with its red beacon.
    const fly = (time: number) => {
      const { crossMs, trailMs, alpha } = BACKDROP.plane;
      const at = (ms: number) => {
        const u = ms / crossMs;
        const x = (flight.right ? u : 1 - u) * (width + 40) - 20;
        // A slow curve rather than a ruler's line.
        return { x, y: height * (flight.from + (flight.to - flight.from) * u ** 1.4) };
      };
      const age = time - flight.start;
      if (age < 0) return;
      const step = 250;
      for (let back = Math.max(0, age - crossMs); back < Math.min(trailMs, age); back += step) {
        const a = at(age - back);
        const b = at(age - Math.min(back + step, age));
        const old = back / trailMs;
        ctx.strokeStyle = `rgb(214 226 238 / ${alpha * (1 - old) ** 1.8 * Math.min(1, back / 400)})`;
        ctx.lineWidth = 0.7 + old * 2.6;
        const apart = 1.1 + old;
        for (const side of [-apart, apart]) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y + side);
          ctx.lineTo(b.x, b.y + side);
          ctx.stroke();
        }
      }
      if (age > crossMs) return;
      const { x, y } = at(age);
      const ahead = at(age + 100);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(ahead.y - y, ahead.x - x));
      ctx.fillStyle = 'rgb(232 238 244 / 0.95)';
      ctx.beginPath();
      // From above, nose first: the body, the swept wings, the tail.
      for (const [px, py] of PLANE) ctx.lineTo(px, py);
      for (const [px, py] of [...PLANE].reverse()) ctx.lineTo(px, -py);
      ctx.fill();
      ctx.restore();
      if (time % 1_400 < 110) {
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgb(255 120 105 / 0.85)';
        ctx.fill();
      }
    };
    // The sky and the terrain stay as they are through a resize: the stars follow the edges, the lines gain or lose
    // points at their end.
    const resize = () => {
      const ratio = window.devicePixelRatio || 1;
      const scaleX = width ? canvas.clientWidth / width : 1;
      const scaleY = height ? canvas.clientHeight / height : 1;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const starCount = Math.round((width * height * 0.5 * BACKDROP.stars) / 10_000);
      stars = stars.slice(0, starCount).map((s) => ({ ...s, x: s.x * scaleX, y: s.y * scaleY }));
      while (stars.length < starCount) stars.push(star());
      const pointCount = Math.ceil(width / BACKDROP.step) + 3;
      layers = BACKDROP.layers.map((layer, i) => {
        const kept = layers[i] ?? { points: [height * layer.base], offset: 0 };
        const points = kept.points.slice(0, pointCount).map((y) => y * scaleY);
        while (points.length < pointCount) points.push(next(points.at(-1)!, i));
        return { points, offset: kept.offset };
      });
    };
    // A smooth curve through the points, by the midpoints between them.
    const trace = (xs: number[], ys: number[]) => {
      ctx.moveTo(xs[0]!, ys[0]!);
      for (let i = 1; i < xs.length - 1; i++) ctx.quadraticCurveTo(xs[i]!, ys[i]!, (xs[i]! + xs[i + 1]!) / 2, (ys[i]! + ys[i + 1]!) / 2);
      ctx.lineTo(xs.at(-1)!, ys.at(-1)!);
    };
    const draw = (time: number) => {
      ctx.clearRect(0, 0, width, height);
      for (const star of stars) {
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgb(225 235 245 / ${star.glow * (0.8 + 0.2 * Math.sin(time / BACKDROP.twinkleMs + star.phase))})`;
        ctx.fill();
      }
      if (!still) fly(time);
      layers.forEach((layer, l) => {
        const { alpha, width: lineWidth } = BACKDROP.layers[l]!;
        const near = l === layers.length - 1;
        const end = near ? width * BACKDROP.now : width + BACKDROP.step;
        const xs: number[] = [];
        const ys: number[] = [];
        for (let i = 0; i < layer.points.length; i++) {
          // The first point off the left edge, so that the line enters the screen.
          const x = (i - 1) * BACKDROP.step - layer.offset;
          const y = layer.points[i]!;
          if (x <= end) {
            xs.push(x);
            ys.push(y);
            continue;
          }
          // The line stops at its last price: the point there read between the two around it.
          const share = (end - xs.at(-1)!) / (x - xs.at(-1)!);
          xs.push(end);
          ys.push(ys.at(-1)! + (y - ys.at(-1)!) * share);
          break;
        }
        const wash = ctx.createLinearGradient(0, Math.min(...ys), 0, height);
        wash.addColorStop(0, rgba(BACKDROP.cyan, alpha * 0.28));
        wash.addColorStop(1, rgba(BACKDROP.cyan, 0));
        ctx.beginPath();
        trace(xs, ys);
        // The near terrain carries on to the edge at the last price's level, under its dashed line.
        if (near) {
          ctx.lineTo(width, ys.at(-1)!);
          ctx.lineTo(width, height);
        } else ctx.lineTo(xs.at(-1)!, height);
        ctx.lineTo(xs[0]!, height);
        ctx.fillStyle = wash;
        ctx.fill();
        ctx.beginPath();
        trace(xs, ys);
        if (near) {
          ctx.strokeStyle = rgba(BACKDROP.cyan, BACKDROP.glow.alpha);
          ctx.lineWidth = lineWidth + BACKDROP.glow.width;
          ctx.stroke();
        }
        ctx.strokeStyle = rgba(BACKDROP.cyan, alpha);
        ctx.lineWidth = lineWidth;
        ctx.stroke();
        if (!near) return;
        // The last price: its level dashed to the edge, its point pulsing.
        const lastY = ys.at(-1)!;
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        ctx.moveTo(end, lastY);
        ctx.lineTo(width, lastY);
        ctx.strokeStyle = rgba(BACKDROP.cyan, 0.35);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
        const pulse = (Math.sin(time / BACKDROP.pulseMs) + 1) / 2;
        ctx.beginPath();
        ctx.arc(end, lastY, 6 + pulse * 7, 0, Math.PI * 2);
        ctx.fillStyle = rgba(BACKDROP.cyan, 0.16 * (1 - pulse) + 0.04);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(end, lastY, 3, 0, Math.PI * 2);
        ctx.fillStyle = rgba(BACKDROP.cyan, 0.95);
        ctx.fill();
      });
    };
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - last < BACKDROP.frameMs) return;
      const elapsed = Math.min(now - last, BACKDROP.maxFrameMs) / 1000;
      last = now;
      layers.forEach((layer, l) => {
        layer.offset += BACKDROP.layers[l]!.speed * elapsed;
        while (layer.offset >= BACKDROP.step) {
          layer.points.shift();
          layer.points.push(next(layer.points.at(-1)!, l));
          layer.offset -= BACKDROP.step;
        }
      });
      if (now > flight.start + BACKDROP.plane.crossMs + BACKDROP.plane.trailMs) flight = nextFlight(now);
      draw(now);
    };
    resize();
    draw(0);
    if (!still) frame = requestAnimationFrame(tick);
    const onResize = () => {
      resize();
      draw(performance.now());
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
    };
  }, []);
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}
