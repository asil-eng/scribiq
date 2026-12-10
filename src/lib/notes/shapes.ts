// "Draw and hold" shape recognition: turns a rough hand-drawn stroke into a
// clean line, circle, ellipse, triangle, rectangle or simple polygon. Only
// geometry - returns the clean shape as a dense list of points, which the
// notebook then renders as an ordinary (uniform-width) stroke.

type P = [number, number];

export type ShapeKind = "line" | "polyline" | "circle" | "ellipse" | "triangle" | "rectangle" | "polygon";

export interface RecognizedShape {
  kind: ShapeKind;
  points: P[];
}

const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function pathLength(pts: P[]) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
  return l;
}

function distToSeg(p: P, a: P, b: P) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
}

// Ramer-Douglas-Peucker: keeps only the points where the path really turns.
function simplify(pts: P[], eps: number): P[] {
  if (pts.length < 3) return pts.slice();
  let maxD = 0;
  let idx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSeg(pts[i], a, b);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD <= eps) return [a, b];
  const left = simplify(pts.slice(0, idx + 1), eps);
  const right = simplify(pts.slice(idx), eps);
  return left.slice(0, -1).concat(right);
}

function sampleSegment(a: P, b: P, out: P[], step = 2.5) {
  const n = Math.max(1, Math.ceil(dist(a, b) / step));
  for (let i = 0; i < n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
}

function samplePolyline(vertices: P[], closed: boolean): P[] {
  const out: P[] = [];
  const vs = closed ? [...vertices, vertices[0]] : vertices;
  for (let i = 1; i < vs.length; i++) sampleSegment(vs[i - 1], vs[i], out);
  out.push(vs[vs.length - 1]);
  return out;
}

// Snap an angle (radians) to the nearest multiple of 90° if within tol.
function snapAngle(theta: number, tolDeg: number) {
  const q = Math.PI / 2;
  const nearest = Math.round(theta / q) * q;
  return Math.abs(theta - nearest) < (tolDeg * Math.PI) / 180 ? nearest : theta;
}

function meanDistToPolygon(pts: P[], vertices: P[], closed: boolean) {
  const vs = closed ? [...vertices, vertices[0]] : vertices;
  let total = 0;
  for (const p of pts) {
    let best = Infinity;
    for (let i = 1; i < vs.length; i++) best = Math.min(best, distToSeg(p, vs[i - 1], vs[i]));
    total += best;
  }
  return total / pts.length;
}

function interiorAngle(prev: P, v: P, next: P) {
  const a1 = Math.atan2(prev[1] - v[1], prev[0] - v[0]);
  const a2 = Math.atan2(next[1] - v[1], next[0] - v[0]);
  let d = Math.abs(a1 - a2);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return (d * 180) / Math.PI;
}

// Principal axis of a point cloud (for orienting ellipses/rectangles).
function principalAngle(pts: P[]) {
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
  }
  cx /= pts.length;
  cy /= pts.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  return 0.5 * Math.atan2(2 * sxy, sxx - syy);
}

// Extents of the points in a frame rotated by `angle`.
function rotatedExtents(pts: P[], angle: number) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [x, y] of pts) {
    const u = x * c + y * s;
    const v = -x * s + y * c;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const toWorld = (u: number, v: number): P => [u * c - v * s, u * s + v * c];
  return { minU, maxU, minV, maxV, toWorld };
}

function fitEllipse(pts: P[]) {
  const angle = snapAngle(principalAngle(pts), 12);
  const e = rotatedExtents(pts, angle);
  let a = (e.maxU - e.minU) / 2;
  let b = (e.maxV - e.minV) / 2;
  const cu = (e.maxU + e.minU) / 2;
  const cv = (e.maxV + e.minV) / 2;
  if (a < 1 || b < 1) return null;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let err = 0;
  for (const [x, y] of pts) {
    const u = x * c + y * s - cu;
    const v = -x * s + y * c - cv;
    const r = Math.sqrt((u / a) ** 2 + (v / b) ** 2);
    err += Math.abs(r - 1) * ((a + b) / 2);
  }
  err /= pts.length;
  const isCircle = Math.min(a, b) / Math.max(a, b) > 0.82;
  if (isCircle) a = b = (a + b) / 2;
  const n = Math.max(48, Math.ceil((Math.PI * (a + b)) / 2.5));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    out.push(e.toWorld(cu + a * Math.cos(t), cv + b * Math.sin(t)));
  }
  return { err, kind: (isCircle ? "circle" : "ellipse") as ShapeKind, points: out };
}

function fitPolygon(pts: P[], diag: number) {
  // Corners of the closed loop.
  let vs = simplify(pts, Math.max(3, diag * 0.06));
  if (dist(vs[0], vs[vs.length - 1]) < diag * 0.2) vs = vs.slice(0, -1);
  // Drop "corners" that are really just a straight edge (e.g. where the
  // stroke started in the middle of a side).
  let changed = true;
  while (changed && vs.length > 3) {
    changed = false;
    for (let i = 0; i < vs.length; i++) {
      const prev = vs[(i - 1 + vs.length) % vs.length];
      const next = vs[(i + 1) % vs.length];
      if (interiorAngle(prev, vs[i], next) > 155) {
        vs.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  if (vs.length < 3 || vs.length > 6) return null;
  const err = meanDistToPolygon(pts, vs, true);

  if (vs.length === 4) {
    const rightAngles = vs.every((v, i) => {
      const ang = interiorAngle(vs[(i + 3) % 4], v, vs[(i + 1) % 4]);
      return Math.abs(ang - 90) < 20;
    });
    if (rightAngles) {
      // Clean rectangle: orient by its longest side, snap to horizontal/
      // vertical when close, and span the drawn points.
      let longest = 0;
      let angle = 0;
      for (let i = 0; i < 4; i++) {
        const a = vs[i];
        const b = vs[(i + 1) % 4];
        const l = dist(a, b);
        if (l > longest) {
          longest = l;
          angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        }
      }
      angle = snapAngle(angle, 10);
      const e = rotatedExtents(pts, angle);
      const corners: P[] = [
        e.toWorld(e.minU, e.minV),
        e.toWorld(e.maxU, e.minV),
        e.toWorld(e.maxU, e.maxV),
        e.toWorld(e.minU, e.maxV),
      ];
      return { err: meanDistToPolygon(pts, corners, true), kind: "rectangle" as ShapeKind, points: samplePolyline(corners, true) };
    }
  }
  return {
    err,
    kind: (vs.length === 3 ? "triangle" : "polygon") as ShapeKind,
    points: samplePolyline(vs, true),
  };
}

// A straight line from a to b (snapped to flat/upright when close), as
// dense points - used when dragging a snapped line's end around.
export function lineShape(a: P, b: P): P[] {
  const length = dist(a, b);
  const angle = snapAngle(Math.atan2(b[1] - a[1], b[0] - a[0]), 5);
  return samplePolyline([a, [a[0] + Math.cos(angle) * length, a[1] + Math.sin(angle) * length]], false);
}

export function shapeCenter(points: P[]): P {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

export function recognizeShape(raw: Array<[number, number, ...number[]]>): RecognizedShape | null {
  const pts: P[] = raw.map((p) => [p[0], p[1]]);
  if (pts.length < 4) return null;
  const length = pathLength(pts);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag < 8 || length < 12) return null;

  const start = pts[0];
  const end = pts[pts.length - 1];
  const closed = dist(start, end) < Math.max(10, diag * 0.22);

  if (!closed) {
    // Straight line?
    const chord = dist(start, end);
    let maxDev = 0;
    for (const p of pts) maxDev = Math.max(maxDev, distToSeg(p, start, end));
    if (chord > 0 && maxDev / chord < 0.07) {
      let angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
      angle = snapAngle(angle, 5);
      const b: P = [start[0] + Math.cos(angle) * chord, start[1] + Math.sin(angle) * chord];
      return { kind: "line", points: samplePolyline([start, b], false) };
    }
    // A few straight segments (an angle, a zig-zag, an arrow head)?
    const vs = simplify(pts, Math.max(3, diag * 0.05));
    if (vs.length >= 3 && vs.length <= 5 && meanDistToPolygon(pts, vs, false) < diag * 0.025) {
      return { kind: "polyline", points: samplePolyline(vs, false) };
    }
    return null;
  }

  const ellipse = fitEllipse(pts);
  const polygon = fitPolygon(pts, diag);
  const tol = diag * 0.045;
  const candidates = [ellipse, polygon].filter((c): c is NonNullable<typeof c> => !!c && c.err < tol);
  if (candidates.length === 0) return null;
  // Prefer the polygon when both fit about equally well - a hand-drawn
  // rectangle or triangle can also look roughly elliptical.
  candidates.sort((a, b) => {
    const bias = (c: typeof a) => (c.kind === "circle" || c.kind === "ellipse" ? c.err * 1.15 : c.err);
    return bias(a) - bias(b);
  });
  const best = candidates[0];
  return { kind: best.kind, points: best.points };
}

// ---------- Shapes tool: drag from a to b to draw a perfect shape ----------

export type DrawShapeKind = "line" | "arrow" | "rectangle" | "ellipse" | "triangle";

function snapAngleTo(theta: number, stepDeg: number) {
  const step = (stepDeg * Math.PI) / 180;
  return Math.round(theta / step) * step;
}

function lineEnd(a: P, b: P, constrain: boolean): P {
  const length = dist(a, b);
  let angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  angle = constrain ? snapAngleTo(angle, 45) : snapAngle(angle, 5);
  return [a[0] + Math.cos(angle) * length, a[1] + Math.sin(angle) * length];
}

// Returns one or more polylines (an arrow is its shaft plus its head).
export function makeShape(kind: DrawShapeKind, a: P, b: P, constrain: boolean, size: number): P[][] {
  if (kind === "line" || kind === "arrow") {
    const end = lineEnd(a, b, constrain);
    const shaft = samplePolyline([a, end], false);
    if (kind === "line") return [shaft];
    const len = dist(a, end);
    if (len < 1) return [shaft];
    const dir = Math.atan2(end[1] - a[1], end[0] - a[0]);
    const head = Math.min(len * 0.45, Math.max(16, size * 6));
    const spread = (28 * Math.PI) / 180;
    const w1: P = [end[0] - Math.cos(dir - spread) * head, end[1] - Math.sin(dir - spread) * head];
    const w2: P = [end[0] - Math.cos(dir + spread) * head, end[1] - Math.sin(dir + spread) * head];
    return [shaft, samplePolyline([w1, end, w2], false)];
  }

  // Box from a to b; Shift makes it square (so circles / squares).
  let w = b[0] - a[0];
  let h = b[1] - a[1];
  if (constrain) {
    const m = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * m;
    h = Math.sign(h || 1) * m;
  }
  const x0 = Math.min(a[0], a[0] + w);
  const x1 = Math.max(a[0], a[0] + w);
  const y0 = Math.min(a[1], a[1] + h);
  const y1 = Math.max(a[1], a[1] + h);

  if (kind === "rectangle") {
    return [samplePolyline([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], true)];
  }
  if (kind === "triangle") {
    // Apex on the side the drag started from - drag down for an upright
    // triangle, up for an upside-down one.
    const apexY = h >= 0 ? y0 : y1;
    const baseY = h >= 0 ? y1 : y0;
    return [samplePolyline([[(x0 + x1) / 2, apexY], [x1, baseY], [x0, baseY]], true)];
  }
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const rx = (x1 - x0) / 2;
  const ry = (y1 - y0) / 2;
  const n = Math.max(48, Math.ceil((Math.PI * (rx + ry)) / 2.5));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    out.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
  }
  return [out];
}
