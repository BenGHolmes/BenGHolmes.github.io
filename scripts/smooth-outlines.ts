// Turns a bike's traced outlines into clean, smooth ones: a few control points per loop that the site
// draws a smooth curve through (see smoothLoopSegments in src/lib/kinematics/drawing.ts).
//
//   node scripts/smooth-outlines.ts src/lib/kinematics/bikes/propain_tyee.json
//
// For each body (frame and every group):
//   1. Rasterise its outline at 0.5 mm, with a disc around each of its pivots, so every pivot sits in
//      a boss and can't end up on or outside the edge.
//   2. Trace the boundary of that, smooth it hard (removes the wobble of a hand tracing), and keep
//      only the points needed to follow it within a tolerance.
//      For the frame, the head tube is added as an exact cylinder on the steering axis, and anything
//      past its top and bottom faces is cut off, so it meets the fork and stem squarely. (The site
//      draws that cylinder with square ends on top of the smoothed outline.)
//   3. Check every pivot is inside, at least MIN_MARGIN from the edge of the drawn curve.
// The file is rewritten with the control points in place of the old outlines. Running it again
// on its own output works (it smooths a little more each time).

import fs from "node:fs";
import { traceBoundaries, signedArea, type Pt } from "../src/lib/lab/trace.ts";
import { HEAD_TUBE_WIDTH, smoothLoopSegments, steeringAxis } from "../src/lib/kinematics/drawing.ts";

const RES = 0.5; // mm per raster cell
const MIN_MARGIN = 6; // mm, pivot to the edge of the drawn outline
/** Per body: boss radius around pivots, smoothing (Gaussian sigma) and point tolerance, all mm. */
const settings = (body: string) =>
  body === "frame" || body === "rear_triangle"
    ? { boss: 13, sigma: 10, tolerance: 2.5 }
    : { boss: 11, sigma: 3, tolerance: 1 };

const file = process.argv[2];
if (!file) throw new Error("usage: node scripts/smooth-outlines.ts <bike.json>");
const bike = JSON.parse(fs.readFileSync(file, "utf8"));
const outlines: Record<string, string | [number, number][][]> = bike.appearance.outlines;

/** Dense points along an outline, either form. */
function sampleOutline(o: string | [number, number][][]): Pt[][] {
  const bezier = (p: Pt, c1: Pt, c2: Pt, q: Pt, out: Pt[]) => {
    for (let t = 0.05; t <= 1.0001; t += 0.05) {
      const u = 1 - t;
      out.push({
        x: u * u * u * p.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * q.x,
        y: u * u * u * p.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * q.y,
      });
    }
  };
  if (typeof o !== "string") {
    return o.map((loop) => {
      const out: Pt[] = [];
      for (const [p, c1, c2, q] of smoothLoopSegments(loop.map(([x, y]) => ({ x, y }))))
        bezier(p, c1, c2, q, out);
      return out;
    });
  }
  // SVG path data as the lab writes it: M x y, then C x1 y1 x2 y2 x y segments, Z.
  return o
    .split("M")
    .filter(Boolean)
    .map((seg) => {
      const n = seg.match(/-?\d+(\.\d+)?/g)!.map(Number);
      let p = { x: n[0], y: n[1] };
      const out: Pt[] = [p];
      for (let i = 2; i + 5 < n.length; i += 6) {
        const q = { x: n[i + 4], y: n[i + 5] };
        bezier(p, { x: n[i], y: n[i + 1] }, { x: n[i + 2], y: n[i + 3] }, q, out);
        p = q;
      }
      return out;
    });
}

function resample(loop: Pt[], step: number): Pt[] {
  const out: Pt[] = [];
  let carry = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i],
      q = loop[(i + 1) % loop.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    let t = carry;
    for (; t < len; t += step)
      out.push({ x: p.x + ((q.x - p.x) * t) / len, y: p.y + ((q.y - p.y) * t) / len });
    carry = t - len;
  }
  return out;
}

function gaussian(pts: Pt[], sigma: number): Pt[] {
  const n = pts.length;
  const half = Math.ceil(sigma * 3);
  const w = Array.from({ length: 2 * half + 1 }, (_, k) =>
    Math.exp(-((k - half) ** 2) / (2 * sigma * sigma)),
  );
  const sum = w.reduce((a, b) => a + b);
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

/** Ramer-Douglas-Peucker on a closed loop. */
function simplify(pts: Pt[], eps: number): Pt[] {
  const open = (p: Pt[]) => {
    const keep = new Uint8Array(p.length);
    keep[0] = keep[p.length - 1] = 1;
    const stack: [number, number][] = [[0, p.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop()!;
      const dx = p[b].x - p[a].x,
        dy = p[b].y - p[a].y,
        L = Math.hypot(dx, dy) || 1;
      let worst = -1,
        worstD = eps;
      for (let i = a + 1; i < b; i++) {
        const d = Math.abs((p[i].x - p[a].x) * dy - (p[i].y - p[a].y) * dx) / L;
        if (d > worstD) [worst, worstD] = [i, d];
      }
      if (worst > 0) {
        keep[worst] = 1;
        stack.push([a, worst], [worst, b]);
      }
    }
    return p.filter((_, i) => keep[i]);
  };
  let far = 0;
  pts.forEach((p, i) => {
    if (Math.hypot(p.x - pts[0].x, p.y - pts[0].y) > Math.hypot(pts[far].x - pts[0].x, pts[far].y - pts[0].y))
      far = i;
  });
  return [...open(pts.slice(0, far + 1)).slice(0, -1), ...open([...pts.slice(far), pts[0]]).slice(0, -1)];
}

/** Even-odd fill of loops plus discs, on a grid. Returns the mask and how to map cells to mm. */
function rasterise(loops: Pt[][], discs: Pt[], r: number) {
  const all = [
    ...loops.flat(),
    ...discs.flatMap((c) => [
      { x: c.x - r, y: c.y - r },
      { x: c.x + r, y: c.y + r },
    ]),
  ];
  const x0 = Math.min(...all.map((p) => p.x)) - 5,
    y0 = Math.min(...all.map((p) => p.y)) - 5;
  const W = Math.ceil((Math.max(...all.map((p) => p.x)) + 5 - x0) / RES);
  const H = Math.ceil((Math.max(...all.map((p) => p.y)) + 5 - y0) / RES);
  const mask = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) {
    const y = y0 + (j + 0.5) * RES;
    const xs: number[] = [];
    for (const l of loops) {
      for (let i = 0; i < l.length; i++) {
        const a = l[i],
          b = l[(i + 1) % l.length];
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - x0) / RES - 0.5));
      const i1 = Math.min(W - 1, Math.floor((xs[k + 1] - x0) / RES - 0.5));
      mask.fill(1, j * W + i0, j * W + i1 + 1);
    }
    for (const c of discs) {
      const dy = y - c.y;
      if (Math.abs(dy) > r) continue;
      const half = Math.sqrt(r * r - dy * dy);
      const i0 = Math.max(0, Math.ceil((c.x - half - x0) / RES - 0.5));
      const i1 = Math.min(W - 1, Math.floor((c.x + half - x0) / RES - 0.5));
      mask.fill(1, j * W + i0, j * W + i1 + 1);
    }
  }
  return { mask, W, H, toMm: (p: Pt) => ({ x: x0 + p.x * RES, y: y0 + p.y * RES }) };
}

function insideAndMargin(p: Pt, loops: Pt[][]) {
  let inside = false,
    margin = Infinity;
  for (const l of loops) {
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
      const a = l[i],
        b = l[j];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      margin = Math.min(margin, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
    }
  }
  return { inside, margin };
}

/** Add the head tube cylinder to the frame's raster and cut off whatever sticks out past its faces. */
function squareHeadTube(r: ReturnType<typeof rasterise>) {
  const { top, bottom, down, forward } = steeringAxis(bike);
  const len = Math.hypot(bottom.x - top.x, bottom.y - top.y);
  const half = HEAD_TUBE_WIDTH / 2;
  for (let j = 0; j < r.H; j++) {
    for (let i = 0; i < r.W; i++) {
      const p = r.toMm({ x: i + 0.5, y: j + 0.5 });
      const along = (p.x - top.x) * down.x + (p.y - top.y) * down.y; // 0 at the top face, len at the bottom
      const side = (p.x - top.x) * forward.x + (p.y - top.y) * forward.y; // + in front of the axis
      if (along >= 0 && along <= len && Math.abs(side) <= half) r.mask[j * r.W + i] = 1;
      // Past the top face, nothing belongs to the frame near the head tube. Past the bottom face,
      // only the down tube does, and it leaves from behind the head tube.
      else if ((along < 0 && Math.abs(side) <= half + 30) || (along > len && side > -half))
        r.mask[j * r.W + i] = 0;
    }
  }
}

const pivotsOf = (body: string): { name: string; x: number; y: number }[] =>
  body === "frame"
    ? bike.points.filter((p: { fixed: boolean }) => p.fixed)
    : bike.points.filter((p: { name: string }) =>
        bike.groups.find((g: { name: string }) => g.name === body)?.points.includes(p.name),
      );

let ok = true;
for (const [body, outline] of Object.entries(outlines)) {
  const { boss, sigma, tolerance } = settings(body);
  const pivots = pivotsOf(body);
  const r = rasterise(sampleOutline(outline), pivots, boss);
  if (body === "frame") squareHeadTube(r);
  const loops = traceBoundaries(r.mask, r.W, r.H)
    .map((l) => l.map(r.toMm))
    .filter((l) => Math.abs(signedArea(l)) > 200) // drop specks under 2 cm²
    .map((l) => simplify(gaussian(resample(l, 1), sigma), tolerance))
    .map((l) => l.map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10] as [number, number]));
  outlines[body] = loops;

  const drawn = sampleOutline(loops);
  const counts = loops.map((l) => l.length).join(" + ");
  console.log(`${body}: ${loops.length} loop(s), ${counts} points`);
  for (const p of pivots) {
    const { inside, margin } = insideAndMargin(p, drawn);
    const good = inside && margin >= MIN_MARGIN;
    if (!good) ok = false;
    console.log(
      `  ${good ? "ok  " : "FAIL"} ${p.name}: ${inside ? "inside" : "OUTSIDE"}, ${margin.toFixed(1)} mm from the edge`,
    );
  }
}

fs.writeFileSync(file, JSON.stringify(bike, null, 2) + "\n");
console.log(
  ok
    ? "All pivots inside with margin. Written."
    : "Some pivots failed the check (see above). Written anyway.",
);
