import { getStroke, type StrokeOptions } from "perfect-freehand";
import type { NotePage, Point, Stroke, InkTool } from "@/lib/notes/model";

// Turning raw pen points into smooth, pressure-sensitive ink. The
// perfect-freehand library computes the outline of the stroke (a filled
// shape, thicker where the pen pressed harder); that outline is then
// filled on screen and written as a vector path into the exported PDF, so
// the two always look the same.

export const HIGHLIGHTER_OPACITY = 0.35;

export function strokeOptions(tool: InkTool, size: number, simulatePressure: boolean, shape = false): StrokeOptions {
  if (shape) {
    return {
      size,
      thinning: 0,
      smoothing: 0.2,
      streamline: 0,
      simulatePressure: false,
      start: { cap: tool === "pen" },
      end: { cap: tool === "pen" },
    };
  }
  if (tool === "highlighter") {
    return {
      size,
      thinning: 0,
      smoothing: 0.5,
      streamline: 0.5,
      simulatePressure: false,
      start: { cap: false },
      end: { cap: false },
    };
  }
  return {
    size,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.35,
    simulatePressure,
    start: { cap: true, taper: 0 },
    end: { cap: true, taper: 0 },
  };
}

export function strokeOutline(
  points: Point[],
  tool: InkTool,
  size: number,
  sim: boolean,
  complete: boolean,
  shape = false
): number[][] {
  return getStroke(points, { ...strokeOptions(tool, size, sim, shape), last: complete });
}

const avg = (a: number, b: number) => (a + b) / 2;

// Outline -> SVG path: a smooth quadratic curve through the midpoints of
// the outline (the perfect-freehand docs' approach). Written with an
// explicit "Q control end" for every segment rather than the shorter "T"
// shorthand, because pdf-lib (used for the exported PDF) mis-parses
// repeated implicit "T" segments - the curve is identical either way, since
// T's reflected control point is exactly the next outline point.
export function outlineToSvgPath(points: number[][]): string {
  const len = points.length;
  if (len < 4) return "";
  const f = (n: number) => n.toFixed(2);
  let d = `M${f(points[0][0])},${f(points[0][1])}`;
  for (let i = 1; i < len - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    d += ` Q${f(a[0])},${f(a[1])} ${f(avg(a[0], b[0]))},${f(avg(a[1], b[1]))}`;
  }
  return d + " Z";
}

const pathCache = new WeakMap<Stroke, { d: string; path: Path2D }>();

export function strokeSvgPath(stroke: Stroke): string {
  return cachedStroke(stroke).d;
}

function cachedStroke(stroke: Stroke) {
  let entry = pathCache.get(stroke);
  if (!entry) {
    const d = outlineToSvgPath(strokeOutline(stroke.points, stroke.tool, stroke.size, !!stroke.sim, true, !!stroke.shape));
    entry = { d, path: new Path2D(d) };
    pathCache.set(stroke, entry);
  }
  return entry;
}

// Dark paper. Black ink is shown (and exported) as near-white on dark pages
// so it stays readable - the same idea as GoodNotes' dark paper. Other
// colours are left as chosen.
export const PAPER_LIGHT = "#ffffff";
export const PAPER_DARK = "#000000";
const BLACK_INK = "#111111";
const BLACK_INK_ON_DARK = "#f1f1f1";

export function isDarkPage(page: NotePage): boolean {
  return page.background.kind === "blank" && !!page.background.dark;
}

export function inkColorFor(color: string, dark: boolean): string {
  return dark && color.toLowerCase() === BLACK_INK ? BLACK_INK_ON_DARK : color;
}

// Highlighter strokes are drawn first, under the pen ink - so highlighting
// over handwriting never dims the writing itself.
export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[], dark = false) {
  for (const pass of ["highlighter", "pen"] as const) {
    for (const s of strokes) {
      if (s.tool !== pass) continue;
      ctx.globalAlpha = pass === "highlighter" ? HIGHLIGHTER_OPACITY : 1;
      ctx.fillStyle = inkColorFor(s.color, dark);
      ctx.fill(cachedStroke(s).path);
    }
  }
  ctx.globalAlpha = 1;
}

export function drawLiveStroke(
  ctx: CanvasRenderingContext2D,
  points: Point[],
  tool: InkTool,
  color: string,
  size: number,
  sim: boolean,
  shape = false
) {
  const d = outlineToSvgPath(strokeOutline(points, tool, size, sim, shape, shape));
  if (!d) return;
  ctx.globalAlpha = tool === "highlighter" ? HIGHLIGHTER_OPACITY : 1;
  ctx.fillStyle = color;
  ctx.fill(new Path2D(d));
  ctx.globalAlpha = 1;
}

// Ruled / grid paper.
export const PATTERN_COLOR = "#c7d2e0";
export const MARGIN_COLOR = "#f2a5a5";
export const PATTERN_COLOR_DARK = "#161a24";
export const MARGIN_COLOR_DARK = "#4a1f26";
export const LINE_GAP = 28;
export const GRID_GAP = 20;

export function patternLines(page: NotePage): {
  lines: Array<[number, number, number, number]>;
  margin: [number, number, number, number] | null;
} {
  const lines: Array<[number, number, number, number]> = [];
  if (page.background.kind !== "blank") return { lines, margin: null };
  const { width: w, height: h } = page;
  if (page.background.pattern === "lined") {
    for (let y = 80; y < h - 20; y += LINE_GAP) lines.push([0, y, w, y]);
    return { lines, margin: [64, 0, 64, h] };
  }
  if (page.background.pattern === "grid") {
    for (let y = GRID_GAP; y < h; y += GRID_GAP) lines.push([0, y, w, y]);
    for (let x = GRID_GAP; x < w; x += GRID_GAP) lines.push([x, 0, x, h]);
  }
  return { lines, margin: null };
}

export function drawPattern(ctx: CanvasRenderingContext2D, page: NotePage) {
  const { lines, margin } = patternLines(page);
  const dark = isDarkPage(page);
  ctx.lineWidth = 0.75;
  ctx.strokeStyle = dark ? PATTERN_COLOR_DARK : PATTERN_COLOR;
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of lines) {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
  if (margin) {
    ctx.strokeStyle = dark ? MARGIN_COLOR_DARK : MARGIN_COLOR;
    ctx.beginPath();
    ctx.moveTo(margin[0], margin[1]);
    ctx.lineTo(margin[2], margin[3]);
    ctx.stroke();
  }
}

export function pointInPolygon(x: number, y: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Which strokes does an eraser swipe from a to b (radius r) touch?
const boundsCache = new WeakMap<Stroke, [number, number, number, number]>();
export function strokeBounds(s: Stroke) {
  let b = boundsCache.get(s);
  if (!b) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of s.points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const pad = s.size / 2;
    b = [minX - pad, minY - pad, maxX + pad, maxY + pad];
    boundsCache.set(s, b);
  }
  return b;
}

export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx - px;
  const cy = ay + t * dy - py;
  return Math.sqrt(cx * cx + cy * cy);
}

export function strokesHitByEraser(
  strokes: Stroke[],
  a: [number, number],
  b: [number, number],
  r: number
): Set<string> {
  const hit = new Set<string>();
  const minX = Math.min(a[0], b[0]) - r;
  const maxX = Math.max(a[0], b[0]) + r;
  const minY = Math.min(a[1], b[1]) - r;
  const maxY = Math.max(a[1], b[1]) + r;
  for (const s of strokes) {
    const [sx1, sy1, sx2, sy2] = strokeBounds(s);
    if (sx2 < minX || sx1 > maxX || sy2 < minY || sy1 > maxY) continue;
    const reach = r + s.size / 2;
    for (const [x, y] of s.points) {
      if (distToSegment(x, y, a[0], a[1], b[0], b[1]) <= reach) {
        hit.add(s.id);
        break;
      }
    }
  }
  return hit;
}
