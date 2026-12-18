// Image processing for the bike lab: the smart brush, outline extraction and smoothing.
// Pure TypeScript, no DOM, so it can be tested in Node.
//
// Coordinates are image pixels: x right, y down. A mask is one byte per pixel (1 = selected),
// row-major, the same size as the photo.

export interface Pt {
  x: number;
  y: number;
}

/** The photo, lightly blurred, in the form the smart brush compares colours in. */
export interface PreparedImage {
  width: number;
  height: number;
  /** RGB, 3 bytes per pixel, after a 3x3 box blur (so weld texture and JPEG noise matter less). */
  rgb: Uint8ClampedArray;
  /** Alpha, 1 byte per pixel. Transparent background counts as "not frame". */
  alpha: Uint8Array;
}

/** Pixels with less alpha than this are never picked up by the smart brush. */
const MIN_ALPHA = 96;

export function prepareImage(rgba: Uint8ClampedArray, width: number, height: number): PreparedImage {
  const n = width * height;
  const rgb = new Uint8ClampedArray(n * 3);
  const alpha = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0,
        g = 0,
        b = 0,
        count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          // Weight colour by opacity: fully transparent pixels can hold any colour (this photo's
          // background is leftover grey and white), which must not look like an edge.
          const j = (yy * width + xx) * 4;
          const a = rgba[j + 3] / 255;
          r += rgba[j] * a;
          g += rgba[j + 1] * a;
          b += rgba[j + 2] * a;
          count++;
        }
      }
      const i = y * width + x;
      rgb[i * 3] = r / count;
      rgb[i * 3 + 1] = g / count;
      rgb[i * 3 + 2] = b / count;
      alpha[i] = rgba[i * 4 + 3];
    }
  }
  return { width, height, rgb, alpha };
}

/** A rectangle of pixels, x0/y0 inclusive, x1/y1 exclusive. Empty when x1 <= x0. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const emptyBox = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

export function growBox(box: Box, x0: number, y0: number, x1: number, y1: number): void {
  box.x0 = Math.min(box.x0, x0);
  box.y0 = Math.min(box.y0, y0);
  box.x1 = Math.max(box.x1, x1);
  box.y1 = Math.max(box.y1, y1);
}

function circleBox(img: { width: number; height: number }, cx: number, cy: number, r: number): Box {
  return {
    x0: Math.max(0, Math.floor(cx - r)),
    y0: Math.max(0, Math.floor(cy - r)),
    x1: Math.min(img.width, Math.ceil(cx + r) + 1),
    y1: Math.min(img.height, Math.ceil(cy + r) + 1),
  };
}

/**
 * The colours a smart-brush stroke is looking for. Colours under the middle of the brush are added
 * as the stroke goes, so dragging along a tube learns its shading, but a stroke on the shock doesn't
 * pick up the pink frame behind it unless the brush centre passes over pink.
 */
export class Palette {
  colors: number[] = []; // flat r, g, b
  static readonly MAX = 128;

  /** Learn the colours within `radius` of (cx, cy). */
  sample(img: PreparedImage, cx: number, cy: number, radius: number, tolerance: number): void {
    const box = circleBox(img, cx, cy, radius);
    const r2 = radius * radius;
    const minNew = (tolerance * 0.4) ** 2; // don't store near-duplicates
    for (let y = box.y0; y < box.y1; y++) {
      for (let x = box.x0; x < box.x1; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > r2) continue;
        const i = y * img.width + x;
        if (img.alpha[i] < MIN_ALPHA) continue;
        if (this.colors.length >= Palette.MAX * 3) return;
        const r = img.rgb[i * 3],
          g = img.rgb[i * 3 + 1],
          b = img.rgb[i * 3 + 2];
        if (this.distance2(r, g, b) > minNew) this.colors.push(r, g, b);
      }
    }
  }

  /** Squared RGB distance to the nearest palette colour. */
  distance2(r: number, g: number, b: number): number {
    let best = Infinity;
    const c = this.colors;
    for (let k = 0; k < c.length; k += 3) {
      const d = (r - c[k]) ** 2 + (g - c[k + 1]) ** 2 + (b - c[k + 2]) ** 2;
      if (d < best) best = d;
    }
    return best;
  }
}

let visited = new Int32Array(0);
let visitStamp = 0;

/**
 * One dab of the smart brush: flood-fill outward from the brush centre, staying inside the brush
 * circle, through pixels whose colour matches the stroke's palette. The fill stops where the colour
 * changes, which is what snaps the selection to the member's edges.
 *
 * Returns the box of pixels that may have changed.
 */
export function smartDab(
  img: PreparedImage,
  mask: Uint8Array,
  cx: number,
  cy: number,
  radius: number,
  palette: Palette,
  tolerance: number,
): Box {
  const { width } = img;
  const n = img.width * img.height;
  if (visited.length !== n) {
    visited = new Int32Array(n);
    visitStamp = 0;
  }
  visitStamp++;
  const box = circleBox(img, cx, cy, radius);
  const r2 = radius * radius;
  const tol2 = tolerance * tolerance;
  const accept = (x: number, y: number, i: number) => {
    if ((x - cx) ** 2 + (y - cy) ** 2 > r2) return false;
    if (img.alpha[i] < MIN_ALPHA) return false;
    return palette.distance2(img.rgb[i * 3], img.rgb[i * 3 + 1], img.rgb[i * 3 + 2]) <= tol2;
  };

  // Seed from the pixels right under the brush centre.
  const stack: number[] = [];
  const seedR = Math.max(1, Math.min(3, radius * 0.25));
  const seedBox = circleBox(img, cx, cy, seedR);
  for (let y = seedBox.y0; y < seedBox.y1; y++) {
    for (let x = seedBox.x0; x < seedBox.x1; x++) {
      const i = y * width + x;
      if ((x - cx) ** 2 + (y - cy) ** 2 > seedR * seedR || !accept(x, y, i)) continue;
      visited[i] = visitStamp;
      stack.push(i);
    }
  }

  while (stack.length) {
    const i = stack.pop()!;
    mask[i] = 1;
    const x = i % width;
    const y = (i - x) / width;
    // 4-connected neighbours, kept inside the brush's bounding box.
    if (x > box.x0) visit(x - 1, y, i - 1);
    if (x < box.x1 - 1) visit(x + 1, y, i + 1);
    if (y > box.y0) visit(x, y - 1, i - width);
    if (y < box.y1 - 1) visit(x, y + 1, i + width);
  }
  return box;

  function visit(x: number, y: number, j: number) {
    if (visited[j] === visitStamp) return;
    visited[j] = visitStamp;
    if (accept(x, y, j)) stack.push(j);
  }
}

/** A plain round brush: set every pixel in the circle to `value` (1 paints, 0 erases). */
export function hardDab(
  img: { width: number; height: number },
  mask: Uint8Array,
  cx: number,
  cy: number,
  radius: number,
  value: 0 | 1,
): Box {
  const box = circleBox(img, cx, cy, radius);
  const r2 = radius * radius;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) mask[y * img.width + x] = value;
    }
  }
  return box;
}

/** Points to dab at between two pointer positions, so fast strokes don't leave gaps. */
export function dabsAlong(a: Pt, b: Pt, radius: number): Pt[] {
  const spacing = Math.max(1, radius * 0.25);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(1, Math.ceil(len / spacing));
  const out: Pt[] = [];
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

// ---------- Outlines ----------

/**
 * Trace the boundaries of a mask as closed polygons through pixel corners. Outer boundaries come
 * out clockwise on screen (positive area by `signedArea`), holes anticlockwise (negative area).
 */
export function traceBoundaries(mask: Uint8Array, width: number, height: number): Pt[][] {
  // Bounding box of the selection, so the work scales with the member, not the photo.
  let bx0 = width,
    by0 = height,
    bx1 = -1,
    by1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) {
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
      }
    }
  }
  if (bx1 < 0) return [];

  // Corner vertices in a grid one bigger than the box. Each boundary edge runs between two
  // corners, with the selected pixel on its right (screen coordinates). Directions:
  // 0 = +x, 1 = +y, 2 = -x, 3 = -y.
  const gw = bx1 - bx0 + 2;
  const gh = by1 - by0 + 2;
  const out0 = new Int32Array(gw * gh).fill(-1); // first outgoing edge at each corner
  const out1 = new Int32Array(gw * gh).fill(-1); // second (only where two regions touch diagonally)
  const edgeStart: number[] = [];
  const edgeDir: number[] = [];
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x];
  const addEdge = (cx: number, cy: number, dir: number) => {
    const v = (cy - by0) * gw + (cx - bx0);
    const e = edgeStart.length;
    edgeStart.push(v);
    edgeDir.push(dir);
    if (out0[v] < 0) out0[v] = e;
    else out1[v] = e;
  };
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      if (!mask[y * width + x]) continue;
      if (!inside(x, y - 1)) addEdge(x, y, 0);
      if (!inside(x + 1, y)) addEdge(x + 1, y, 1);
      if (!inside(x, y + 1)) addEdge(x + 1, y + 1, 2);
      if (!inside(x - 1, y)) addEdge(x, y + 1, 3);
    }
  }

  const DX = [1, 0, -1, 0];
  const DY = [0, 1, 0, -1];
  const used = new Uint8Array(edgeStart.length);
  const loops: Pt[][] = [];
  for (let first = 0; first < edgeStart.length; first++) {
    if (used[first]) continue;
    const loop: Pt[] = [];
    let e = first;
    let prevDir = -1;
    while (e >= 0 && !used[e]) {
      used[e] = 1;
      const v = edgeStart[e];
      const dir = edgeDir[e];
      if (dir !== prevDir) loop.push({ x: (v % gw) + bx0, y: Math.floor(v / gw) + by0 }); // corners only
      prevDir = dir;
      const end = v + DX[dir] + DY[dir] * gw;
      // At a diagonal touch there are two ways on; prefer turning right, which keeps regions that
      // only touch at a corner as separate outlines.
      const a = out0[end],
        b = out1[end];
      if (b < 0 || used[b]) e = a;
      else if (used[a]) e = b;
      else e = edgeDir[a] === (dir + 1) % 4 ? a : edgeDir[b] === (dir + 1) % 4 ? b : a;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Shoelace area in screen coordinates: positive for outer boundaries, negative for holes. */
export function signedArea(loop: Pt[]): number {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i],
      q = loop[(i + 1) % loop.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Points every `spacing` px around a closed polygon. */
function resample(loop: Pt[], spacing: number): Pt[] {
  const out: Pt[] = [];
  let carry = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i],
      q = loop[(i + 1) % loop.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    let t = carry;
    while (t < len) {
      out.push({ x: p.x + ((q.x - p.x) * t) / len, y: p.y + ((q.y - p.y) * t) / len });
      t += spacing;
    }
    carry = t - len;
  }
  return out;
}

/** Gaussian blur of a closed polyline's coordinates (wraps around). */
function gaussianSmooth(pts: Pt[], sigma: number): Pt[] {
  const n = pts.length;
  sigma = Math.min(sigma, n / 6);
  if (sigma < 0.3) return pts;
  const half = Math.ceil(sigma * 3);
  const w: number[] = [];
  let sum = 0;
  for (let k = -half; k <= half; k++) {
    const v = Math.exp(-(k * k) / (2 * sigma * sigma));
    w.push(v);
    sum += v;
  }
  return pts.map((_, i) => {
    let x = 0,
      y = 0;
    for (let k = -half; k <= half; k++) {
      const p = pts[(((i + k) % n) + n) % n];
      x += p.x * w[k + half];
      y += p.y * w[k + half];
    }
    return { x: x / sum, y: y / sum };
  });
}

/** Ramer-Douglas-Peucker simplification of an open polyline. */
function simplifyOpen(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    const a = pts[i0],
      b = pts[i1];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    let worst = -1,
      worstD = eps;
    for (let i = i0 + 1; i < i1; i++) {
      const d = Math.abs((pts[i].x - a.x) * dy - (pts[i].y - a.y) * dx) / len;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([i0, worst], [worst, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** RDP for a closed loop: split at the point farthest from the first, simplify both halves. */
function simplifyClosed(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 6) return pts;
  let far = 0,
    farD = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i].x - pts[0].x) ** 2 + (pts[i].y - pts[0].y) ** 2;
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const a = simplifyOpen(pts.slice(0, far + 1), eps);
  const b = simplifyOpen([...pts.slice(far), pts[0]], eps);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

export interface OutlineOptions {
  /** Gaussian smoothing radius in px. Bigger is smoother but rounds off sharp corners. */
  smoothing: number;
  /** Holes smaller than this many px² are filled (logos, decals, specks). */
  minHole: number;
  /** Separate blobs smaller than this many px² are dropped (stray brush hits). */
  minIsland: number;
}

/** A member's outline: smooth closed loops in image px. Holes have negative signed area. */
export function maskOutline(mask: Uint8Array, width: number, height: number, opts: OutlineOptions): Pt[][] {
  const loops = traceBoundaries(mask, width, height);
  const out: Pt[][] = [];
  for (const loop of loops) {
    const area = signedArea(loop);
    if (area > 0 && area < opts.minIsland) continue;
    if (area < 0 && -area < opts.minHole) continue;
    const smooth = gaussianSmooth(resample(loop, 1), opts.smoothing);
    const simple = simplifyClosed(smooth, 0.2);
    if (simple.length >= 3) out.push(simple);
  }
  return out;
}

/**
 * SVG path data for smooth closed loops: a Catmull-Rom spline through the points, written as cubic
 * Béziers. `map` converts each point (e.g. image px to mm); it must be affine, which keeps the
 * Bézier exact. Use fill-rule="evenodd" so holes show.
 */
export function loopsToPath(loops: Pt[][], map: (p: Pt) => Pt = (p) => p, digits = 2): string {
  const f = (v: number) => {
    const s = v.toFixed(digits);
    return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
  };
  const parts: string[] = [];
  for (const loop of loops) {
    const p = loop.map(map);
    const n = p.length;
    if (n < 3) continue;
    let d = `M${f(p[0].x)} ${f(p[0].y)}`;
    for (let i = 0; i < n; i++) {
      const p0 = p[(i - 1 + n) % n],
        p1 = p[i],
        p2 = p[(i + 1) % n],
        p3 = p[(i + 2) % n];
      const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
      const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
      d += `C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(p2.x)} ${f(p2.y)}`;
    }
    parts.push(d + "Z");
  }
  return parts.join("");
}

// ---------- Saving masks ----------

/** Run-length encode a 0/1 mask: alternating run lengths, starting with a run of 0s. */
export function encodeMask(mask: Uint8Array): Uint32Array {
  const runs: number[] = [];
  let current = 0,
    run = 0;
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i] ? 1 : 0;
    if (v === current) run++;
    else {
      runs.push(run);
      current = v;
      run = 1;
    }
  }
  runs.push(run);
  return Uint32Array.from(runs);
}

export function decodeMask(runs: Uint32Array, length: number): Uint8Array {
  const mask = new Uint8Array(length);
  let i = 0,
    v = 0;
  for (const run of runs) {
    if (v) mask.fill(1, i, i + run);
    i += run;
    v ^= 1;
  }
  return mask;
}

// ---------- Snapping an axis to a tube's edges ----------

/** Colour and alpha at a fractional pixel position (bilinear). */
function sampleAt(img: PreparedImage, x: number, y: number): [number, number, number, number] {
  const x0 = Math.max(0, Math.min(img.width - 2, Math.floor(x)));
  const y0 = Math.max(0, Math.min(img.height - 2, Math.floor(y)));
  const fx = Math.max(0, Math.min(1, x - x0)),
    fy = Math.max(0, Math.min(1, y - y0));
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (const [dx, dy, w] of [
    [0, 0, (1 - fx) * (1 - fy)],
    [1, 0, fx * (1 - fy)],
    [0, 1, (1 - fx) * fy],
    [1, 1, fx * fy],
  ]) {
    const i = (y0 + dy) * img.width + x0 + dx;
    out[0] += img.rgb[i * 3] * w;
    out[1] += img.rgb[i * 3 + 1] * w;
    out[2] += img.rgb[i * 3 + 2] * w;
    out[3] += img.alpha[i] * w;
  }
  return out;
}

/** Straight line through points by total least squares: centroid, unit direction, RMS distance. */
function fitLine(pts: Pt[]): { c: Pt; d: Pt; rms: number; residuals: number[] } {
  const c = {
    x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
    y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
  };
  let sxx = 0,
    sxy = 0,
    syy = 0;
  for (const p of pts) {
    sxx += (p.x - c.x) ** 2;
    sxy += (p.x - c.x) * (p.y - c.y);
    syy += (p.y - c.y) ** 2;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const d = { x: Math.cos(angle), y: Math.sin(angle) };
  const residuals = pts.map((p) => Math.abs((p.x - c.x) * d.y - (p.y - c.y) * d.x));
  const rms = Math.sqrt(residuals.reduce((s, r) => s + r * r, 0) / pts.length);
  return { c, d, rms, residuals };
}

export interface EdgeFit {
  side: "left" | "right";
  /** Where the edge was found on each scan line (image px). */
  points: Pt[];
  /** The fitted edge, as a segment for drawing. */
  a: Pt;
  b: Pt;
  rms: number;
  used: boolean;
}

export interface AxisFit {
  top: Pt;
  bottom: Pt;
  edges: EdgeFit[];
  /** How far the axis turned, degrees. */
  turned: number;
}

/**
 * Snap a roughly clicked tube axis (e.g. the head tube's top and bottom centres) to the tube's
 * straight edges. Scan lines across the axis find each edge (the outermost strong colour change, so
 * decals and welds inside the tube are skipped); a straight line is fitted to each edge, and edges
 * that aren't straight (hidden by a junction, say) are ignored. The axis keeps its midpoint and
 * takes the fitted edges' direction, which is far more precise than two clicks on a short tube.
 * Returns null if no clean edge is found.
 */
export function fitAxisToEdges(img: PreparedImage, top: Pt, bottom: Pt): AxisFit | null {
  const len = Math.hypot(bottom.x - top.x, bottom.y - top.y);
  if (len < 10) return null;
  const u = { x: (bottom.x - top.x) / len, y: (bottom.y - top.y) / len };
  const n = { x: -u.y, y: u.x };
  const stations = Math.max(12, Math.round((len * 0.7) / 3));
  const reach = len * 0.6;
  const edges: EdgeFit[] = [];

  for (const [side, s] of [
    ["right", 1],
    ["left", -1],
  ] as const) {
    let pts: Pt[] = [];
    for (let k = 0; k < stations; k++) {
      const t = (0.15 + (0.7 * k) / (stations - 1)) * len;
      const c = { x: top.x + u.x * t, y: top.y + u.y * t };
      const at = (d: number) => sampleAt(img, c.x + n.x * s * d, c.y + n.y * s * d);
      const step = 0.5;
      const grads: number[] = [];
      for (let d = 2; d <= reach; d += step) {
        const p = at(d - 1),
          q = at(d + 1);
        grads.push(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2], p[3] - q[3]));
      }
      const max = Math.max(...grads);
      if (max < 30) continue;
      // Outermost strong change: the tube's silhouette, not a decal inside it.
      let i = grads.length - 1;
      while (i > 0 && grads[i] < max * 0.5) i--;
      while (i < grads.length - 1 && grads[i + 1] > grads[i]) i++; // climb to the local peak
      while (i > 0 && grads[i - 1] > grads[i]) i--;
      let offset = 0; // parabolic sub-sample refinement
      if (i > 0 && i < grads.length - 1) {
        const [a, b, c2] = [grads[i - 1], grads[i], grads[i + 1]];
        const den = a - 2 * b + c2;
        if (den < 0) offset = (0.5 * (a - c2)) / den;
      }
      const d = 2 + (i + offset) * step;
      pts.push({ x: c.x + n.x * s * d, y: c.y + n.y * s * d });
    }
    if (pts.length < 4) continue;
    let fit = fitLine(pts);
    const keep = pts.filter((_, j) => fit.residuals[j] <= Math.max(1.5, 2.5 * fit.rms));
    if (keep.length >= 4 && keep.length < pts.length) {
      pts = keep;
      fit = fitLine(pts);
    }
    if (fit.d.x * u.x + fit.d.y * u.y < 0) fit.d = { x: -fit.d.x, y: -fit.d.y };
    // Ends of the fitted segment, at the first and last station.
    const along = pts.map((p) => (p.x - fit.c.x) * fit.d.x + (p.y - fit.c.y) * fit.d.y);
    const [t0, t1] = [Math.min(...along), Math.max(...along)];
    edges.push({
      side,
      points: pts,
      a: { x: fit.c.x + fit.d.x * t0, y: fit.c.y + fit.d.y * t0 },
      b: { x: fit.c.x + fit.d.x * t1, y: fit.c.y + fit.d.y * t1 },
      rms: fit.rms,
      used: pts.length >= stations * 0.6 && fit.rms < 1.5,
    });
  }

  const used = edges.filter((e) => e.used);
  if (!used.length) return null;
  // Average direction of the clean edges; adding the segments weights each by its length.
  let dx = 0,
    dy = 0;
  for (const e of used) {
    dx += e.b.x - e.a.x;
    dy += e.b.y - e.a.y;
  }
  const dl = Math.hypot(dx, dy);
  const d = { x: dx / dl, y: dy / dl };
  // Keep the midpoint and each click's position along the axis.
  const m = { x: (top.x + bottom.x) / 2, y: (top.y + bottom.y) / 2 };
  const proj = (p: Pt) => {
    const t = (p.x - m.x) * d.x + (p.y - m.y) * d.y;
    return { x: m.x + d.x * t, y: m.y + d.y * t };
  };
  const turned = (Math.atan2(u.x * d.y - u.y * d.x, u.x * d.x + u.y * d.y) * 180) / Math.PI;
  return { top: proj(top), bottom: proj(bottom), edges, turned };
}
