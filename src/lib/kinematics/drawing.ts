// Turns a bike definition into SVG paths. Pure functions, no DOM.
//
// Everything is built in frame space (mm, y up). The returned `transform` pitches and lifts the frame
// so both tyres sit on the ground (y = 0 in ground space), which matters for mixed wheel sizes, then
// flips y for SVG.
//
// Draws top-out by default. Pass a `Pose` (solved linkage points and fork travel) to draw the bike
// compressed: each linkage group's outline moves rigidly with its solved pivots.

import type { BikeDefinition, Shape } from "./bike";

export interface Vec {
  x: number;
  y: number;
}

/** One SVG path. `cls` selects its colours in the component's CSS. */
export interface Part {
  d: string;
  cls: string;
  /** SVG transform in frame space, for a linkage group that has moved rigidly from top-out. */
  transform?: string;
  /** Part of the frame (or something bolted to it): grabbing it drags the bike. */
  grab?: boolean;
}

export interface BikeDrawing {
  viewBox: string;
  /** Left and right edges of the view box, in ground space (mm). */
  viewX: [number, number];
  /** Frame space to SVG: pitch and lift onto the ground, then flip y. */
  transform: string;
  parts: Part[];
  /** The ground line, in SVG coordinates (outside `transform`). */
  ground: string;
}

/** A compressed state: solved linkage point positions (frame space) and fork travel (mm). */
export interface Pose {
  points: Map<string, Vec>;
  forkTravel: number;
  /** Where the frame is: BB height above the ground line and pitch (rad). Default: both tyres on flat ground. */
  placement?: { y: number; pitch: number };
}

const DEG = Math.PI / 180;
/** Outside diameter of the head tube, drawn as a square-ended cylinder on the steering axis. */
export const HEAD_TUBE_WIDTH = 56;

const vec = (x: number, y: number): Vec => ({ x, y });
const add = (a: Vec, b: Vec): Vec => vec(a.x + b.x, a.y + b.y);
const sub = (a: Vec, b: Vec): Vec => vec(a.x - b.x, a.y - b.y);
const scale = (a: Vec, k: number): Vec => vec(a.x * k, a.y * k);
const length = (a: Vec): number => Math.hypot(a.x, a.y);
const rotate = (a: Vec, angle: number): Vec =>
  vec(a.x * Math.cos(angle) - a.y * Math.sin(angle), a.x * Math.sin(angle) + a.y * Math.cos(angle));
/** Unit normal on the right-hand side of a direction (y up). */
const right = (a: Vec): Vec => vec(a.y, -a.x);
const fmt = (n: number) => +n.toFixed(2);
const pt = (p: Vec) => `${fmt(p.x)} ${fmt(p.y)}`;

// ---------- Shapes ----------

/** Convex hull, counter-clockwise (y up), by the monotone chain method. */
function convexHull(points: Vec[]): Vec[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Vec, a: Vec, b: Vec) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (pts: Vec[]) => {
    const out: Vec[] = [];
    for (const p of pts) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 1e-9) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  const hull = [...half(sorted), ...half([...sorted].reverse())];
  return hull.length ? hull : sorted.slice(0, 1);
}

export function circlePath(c: Vec, r: number): string {
  return `M${fmt(c.x + r)} ${fmt(c.y)}A${fmt(r)} ${fmt(r)} 0 1 1 ${fmt(c.x - r)} ${fmt(c.y)}A${fmt(r)} ${fmt(r)} 0 1 1 ${fmt(c.x + r)} ${fmt(c.y)}Z`;
}

/** Rounded plate: every point of the hull grown outward by r. A two-point plate is a tube. */
export function platePath(points: Vec[], r: number): string {
  const hull = convexHull(points);
  if (hull.length === 1) return circlePath(hull[0], r);
  const normals = hull.map((a, i) => {
    const d = sub(hull[(i + 1) % hull.length], a);
    return scale(right(d), r / length(d)); // outward for a counter-clockwise hull
  });
  let d = `M${pt(add(hull[0], normals[0]))}`;
  hull.forEach((_, i) => {
    const j = (i + 1) % hull.length;
    d += `L${pt(add(hull[j], normals[i]))}`;
    d += `A${fmt(r)} ${fmt(r)} 0 0 1 ${pt(add(hull[j], normals[j]))}`;
  });
  return d + "Z";
}

/**
 * A smooth closed curve through every point of a loop: a centripetal Catmull-Rom spline, as cubic
 * Bézier segments [start, control 1, control 2, end]. The centripetal form doesn't overshoot or loop
 * where points are unevenly spaced, so a handful of points gives a clean shape.
 */
export function smoothLoopSegments(loop: Vec[]): [Vec, Vec, Vec, Vec][] {
  const n = loop.length;
  const knot = (a: Vec, b: Vec) => Math.max(Math.sqrt(length(sub(b, a))), 1e-6);
  return loop.map((p1, i) => {
    const p0 = loop[(i - 1 + n) % n],
      p2 = loop[(i + 1) % n],
      p3 = loop[(i + 2) % n];
    const [t01, t12, t23] = [knot(p0, p1), knot(p1, p2), knot(p2, p3)];
    // Tangents at p1 and p2, scaled to the p1-p2 segment.
    const m1 = add(
      sub(p2, p1),
      scale(sub(scale(sub(p1, p0), 1 / t01), scale(sub(p2, p0), 1 / (t01 + t12))), t12),
    );
    const m2 = add(
      sub(p2, p1),
      scale(sub(scale(sub(p3, p2), 1 / t23), scale(sub(p3, p1), 1 / (t12 + t23))), t12),
    );
    return [p1, add(p1, scale(m1, 1 / 3)), sub(p2, scale(m2, 1 / 3)), p2];
  });
}

/** SVG path for smooth closed loops of control points (see smoothLoopSegments). */
export function smoothLoopsPath(loops: [number, number][][]): string {
  return loops
    .map((loop) => {
      const segs = smoothLoopSegments(loop.map(([x, y]) => vec(x, y)));
      return `M${pt(segs[0][0])}${segs.map(([, c1, c2, p]) => `C${pt(c1)} ${pt(c2)} ${pt(p)}`).join("")}Z`;
    })
    .join("");
}

/** Tube with round ends. */
const tubePath = (a: Vec, b: Vec, width: number) => platePath([a, b], width / 2);

/**
 * Tube with flat ends, like a cut tube. A flat end placed on another tube's centreline stays inside
 * that tube (when it is no wider), so joints don't bulge the way round ends do.
 */
export function barPath(a: Vec, b: Vec, width: number): string {
  const d = sub(b, a);
  const n = scale(right(d), width / 2 / length(d));
  return `M${pt(add(a, n))}L${pt(add(b, n))}L${pt(sub(b, n))}L${pt(sub(a, n))}Z`;
}

// ---------- Bike ----------

/**
 * The head tube: its top and bottom centres, the unit vector down the steering axis, and the unit
 * vector perpendicular to it pointing forward. From the traced head tube when there is one,
 * otherwise from the chart's reach, stack, head angle and head tube length.
 */
export function steeringAxis(bike: BikeDefinition): { top: Vec; bottom: Vec; down: Vec; forward: Vec } {
  const g = bike.geometry;
  let top: Vec, bottom: Vec, down: Vec;
  if (g.head_tube) {
    top = vec(...g.head_tube.top);
    bottom = vec(...g.head_tube.bottom);
    down = scale(sub(bottom, top), 1 / length(sub(bottom, top)));
  } else {
    down = vec(Math.cos(g.head_angle * DEG), -Math.sin(g.head_angle * DEG));
    top = vec(g.reach, g.stack);
    bottom = add(top, scale(down, g.head_tube_length));
  }
  return { top, bottom, down, forward: vec(-down.y, down.x) };
}

/** Every named point in frame space: linkage points, cosmetic points and chart-derived landmarks. */
export function landmarks(bike: BikeDefinition): Map<string, Vec> {
  const g = bike.geometry;
  const pts = new Map<string, Vec>();
  for (const p of [...bike.points, ...bike.appearance.extra_points]) pts.set(p.name, vec(p.x, p.y));

  const { top: htTop, bottom: htBottom, down, forward } = steeringAxis(bike);
  const seatDir = vec(-Math.cos(g.seat_angle_actual * DEG), Math.sin(g.seat_angle_actual * DEG));

  pts.set("bb", vec(0, 0));
  pts.set("head_tube_top", htTop);
  pts.set("head_tube_bottom", htBottom);
  pts.set("seat_tube_top", scale(seatDir, g.seat_tube_length));
  pts.set("front_axle", add(htBottom, add(scale(down, g.fork.axle_to_crown), scale(forward, g.fork.offset))));
  return pts;
}

export const tyreRadius = (w: { bead_diameter: number; tyre_width: number }) =>
  w.bead_diameter / 2 + w.tyre_width;

/** Frame pitch (radians, anticlockwise = nose up) that puts both tyres on flat ground. */
export function groundPitch(bike: BikeDefinition, pts: Map<string, Vec>): number {
  const g = bike.geometry;
  const span = sub(pts.get("front_axle")!, pts.get("rear_axle")!);
  return (
    Math.asin((tyreRadius(g.wheels.front) - tyreRadius(g.wheels.rear)) / length(span)) -
    Math.atan2(span.y, span.x)
  );
}

/**
 * The bike's geometry with both tyres on flat ground, at top-out, as a geometry chart would list it
 * (mm and degrees). Use it to check a traced bike against the manufacturer's chart.
 */
export function groundGeometry(bike: BikeDefinition) {
  const pts = landmarks(bike);
  const pitch = groundPitch(bike, pts);
  const ground = (name: string) => rotate(pts.get(name)!, pitch);
  const [rear, front, htTop] = [ground("rear_axle"), ground("front_axle"), ground("head_tube_top")];
  const { down } = steeringAxis(bike);
  const axis = rotate(scale(down, -1), pitch); // up the steering axis
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return {
    pitch: r1(pitch / DEG),
    head_angle: r1(Math.atan2(axis.y, -axis.x) / DEG),
    reach: r1(htTop.x),
    stack: r1(htTop.y),
    wheelbase: r1(front.x - rear.x),
    chainstay_horizontal: r1(-rear.x),
    bb_height: r1(tyreRadius(bike.geometry.wheels.rear) - rear.y),
    bb_drop_rear: r1(rear.y),
    bb_drop_front: r1(front.y),
  };
}

/**
 * Rigid transform (as an SVG matrix) taking a group from its top-out points to its solved points,
 * fitted to the group's first two points. Returns undefined if it hasn't moved.
 */
function groupTransform(names: string[], top: Map<string, Vec>, live: Map<string, Vec>): string | undefined {
  const [p0, p1] = names.map((n) => top.get(n)!);
  const [q0, q1] = names.map((n) => live.get(n)!);
  const angle = Math.atan2(q1.y - q0.y, q1.x - q0.x) - Math.atan2(p1.y - p0.y, p1.x - p0.x);
  const t = sub(q0, rotate(p0, angle));
  if (Math.abs(angle) < 1e-9 && Math.abs(t.x) < 1e-6 && Math.abs(t.y) < 1e-6) return undefined;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return `matrix(${+c.toFixed(6)} ${+s.toFixed(6)} ${+(-s).toFixed(6)} ${+c.toFixed(6)} ${fmt(t.x)} ${fmt(t.y)})`;
}

export function drawBike(bike: BikeDefinition, pose?: Pose): BikeDrawing {
  const g = bike.geometry;
  const look = bike.appearance;
  const topPts = landmarks(bike);
  const { down, forward } = steeringAxis(bike);
  const up = scale(down, -1);

  // Live positions: solved linkage points, and the front axle pushed up the steering axis.
  const pts = new Map(topPts);
  if (pose) {
    for (const [name, p] of pose.points) pts.set(name, p);
    pts.set("front_axle", add(topPts.get("front_axle")!, scale(up, pose.forkTravel)));
  }
  const at = (name: string) => pts.get(name)!;
  const parts: Part[] = [];
  const push = (cls: string, d: string, extra: Partial<Part> = {}) => parts.push({ cls, d, ...extra });

  const rearAxle = at("rear_axle");
  const frontAxle = at("front_axle");
  const rearR = tyreRadius(g.wheels.rear);
  const frontR = tyreRadius(g.wheels.front);

  // Pitch the frame so both tyres touch flat ground.
  const pitch = pose?.placement?.pitch ?? groundPitch(bike, pts);
  const groundY = pose?.placement ? -pose.placement.y : rotate(rearAxle, pitch).y - rearR;

  /** Draw shapes as one silhouette: all outlines first, then all fills on top. */
  const body = (cls: string, paths: string[], extra: Partial<Part> = {}) => {
    paths.forEach((d) => push(`${cls} outline`, d, extra));
    paths.forEach((d) => push(`${cls} fill`, d, extra));
  };
  // Frame tubes have flat ends; an end on a pivot gets a round boss, since pivots are round.
  const pivots = new Set(bike.points.map((p) => p.name));

  // Wheels.
  for (const [axle, wheel, rotor] of [
    [rearAxle, g.wheels.rear, look.rotors.rear],
    [frontAxle, g.wheels.front, look.rotors.front],
  ] as const) {
    push("tyre", circlePath(axle, wheel.bead_diameter / 2 + wheel.tyre_width / 2));
    push("rim", circlePath(axle, wheel.bead_diameter / 2));
    push("rotor", circlePath(axle, rotor / 2));
    push("rotor", circlePath(axle, rotor / 2 - 14));
  }

  // Fork: crown, stanchions and lowers all on the steering axis; the offset is in the dropout,
  // which juts forward from the bottom of the lowers to the axle.
  // Compressing slides the lowers up over the stanchions, which stay put.
  const crownTop = at("head_tube_bottom");
  const crownBottom = add(crownTop, scale(down, 30));
  const legBottomTop = add(crownTop, scale(down, g.fork.axle_to_crown));
  const legBottom = add(legBottomTop, scale(up, pose?.forkTravel ?? 0));
  const lowersTop = add(legBottom, scale(up, 330));
  body("fork", [
    barPath(crownTop, crownBottom, 64),
    barPath(crownBottom, add(legBottomTop, scale(up, 330)), 36),
    platePath([lowersTop, legBottom], 23),
    platePath([legBottom, frontAxle], 20),
  ]);

  // Seatpost and saddle (a dropper, with its collar at the top of the seat tube).
  // The post slides along the line from seatpost_axis[0] to the collar at seatpost_axis[1].
  const [postBase, collar] = look.rider.seatpost_axis.map(at);
  const postDir = scale(sub(collar, postBase), 1 / length(sub(collar, postBase)));
  const clamp = add(collar, scale(postDir, look.rider.seatpost_exposed));
  body(
    "part",
    [
      tubePath(collar, clamp, 31.6),
      barPath(add(collar, scale(postDir, -10)), add(collar, scale(postDir, 22)), 40),
      platePath([add(clamp, vec(-125, 30)), add(clamp, vec(140, 24)), add(clamp, vec(0, 16))], 11),
    ],
    { grab: true },
  );

  // Cockpit: spacers and steerer, stem perpendicular to the steerer, then the bar rising to the grip.
  const stemAt = add(at("head_tube_top"), scale(up, 10 + look.rider.spacers + 20));
  const barClamp = add(stemAt, scale(forward, look.rider.stem_length));
  const grip = add(barClamp, vec(-35, look.rider.bar_rise));
  body(
    "part",
    [
      tubePath(at("head_tube_top"), add(at("head_tube_top"), scale(up, 10 + look.rider.spacers + 40)), 36),
      tubePath(stemAt, barClamp, 38),
      tubePath(barClamp, grip, 24),
      circlePath(barClamp, 19),
    ],
    { grab: true },
  );

  // Frame and every linkage group: the traced outline if there is one, else the shapes, else a
  // rounded plate around the group's points. The shock is always drawn from parameters below.
  // Shapes are built at top-out; a moved group gets a rigid transform instead.
  const atTop = (name: string) => topPts.get(name)!;
  const topShapePaths = (s: Shape): string[] => {
    if ("plate" in s) return [platePath(s.plate.map(atTop), s.radius)];
    const [a, b] = s.tube;
    const bosses = s.tube.filter((p) => pivots.has(p)).map((p) => circlePath(atTop(p), s.width / 2));
    return [barPath(atTop(a), atTop(b), s.width), ...bosses];
  };
  const shapesFor = (name: string, points: string[]): string[] => {
    const traced = look.outlines?.[name];
    if (typeof traced === "string") return [traced];
    if (traced) return [smoothLoopsPath(traced)];
    return (
      look.bodies?.[name]?.flatMap(topShapePaths) ?? (points.length ? [platePath(points.map(atTop), 16)] : [])
    );
  };
  // A frame drawn from an outline gets an exact head tube on the steering axis, square at both ends,
  // so the fork crown and stem sit flush on it (smooth-outlines.ts trims the outline to match).
  const frameShapes = shapesFor("frame", []);
  if (look.outlines?.frame) {
    const { top, bottom } = steeringAxis(bike);
    frameShapes.push(barPath(top, bottom, HEAD_TUBE_WIDTH));
  }
  body("frame", frameShapes, { grab: true });

  // Shock: damper body between the eyes, air can from the can end.
  const [s0, s1] = bike.shock.points.map(at);
  const canEnd = look.shock.can_end === bike.shock.points[0] ? s0 : s1;
  const otherEnd = canEnd === s0 ? s1 : s0;
  const shockLen = length(sub(otherEnd, canEnd));
  const shockDir = scale(sub(otherEnd, canEnd), 1 / shockLen);
  // The can keeps its top-out length; compressing slides the shaft into it.
  const [t0, t1] = bike.shock.points.map(atTop);
  const canLength = length(sub(t1, t0)) - bike.shock.stroke - 2 * look.shock.eye_radius;
  body("shock", [
    tubePath(canEnd, otherEnd, look.shock.body_diameter),
    tubePath(
      add(canEnd, scale(shockDir, look.shock.eye_radius)),
      add(canEnd, scale(shockDir, look.shock.eye_radius + canLength)),
      look.shock.can_diameter,
    ),
    circlePath(s0, look.shock.eye_radius),
    circlePath(s1, look.shock.eye_radius),
  ]);

  for (const group of bike.groups) {
    const transform = pose ? groupTransform(group.points, topPts, pts) : undefined;
    body("link", shapesFor(group.name, group.points), transform ? { transform } : {});
  }

  // Pivots last, so they sit on top. Fixed (frame) pivots are drawn filled.
  for (const p of bike.points) push(p.fixed ? "pivot fixed" : "pivot", circlePath(at(p.name), 7));
  push("pivot fixed", circlePath(at("bb"), 10));

  // View box: from the top-out pose in ground coordinates, so it doesn't change as the bike moves.
  // Ground space has the ground at y = 0; SVG flips y.
  const topPitch = groundPitch(bike, topPts);
  const topRear = topPts.get("rear_axle")!;
  const topFront = topPts.get("front_axle")!;
  const lift = rotate(topRear, topPitch).y - rearR;
  const ground = (p: Vec) => sub(rotate(p, topPitch), vec(0, lift));
  const extents = [
    ground(add(topRear, vec(-rearR, 0))),
    ground(add(topFront, vec(frontR, 0))),
    ground(add(clamp, vec(0, 60))),
    ground(add(grip, vec(0, 30))),
  ];
  const margin = 30;
  const minX = Math.min(...extents.map((p) => p.x)) - margin;
  const maxX = Math.max(...extents.map((p) => p.x)) + margin;
  const maxY = Math.max(...extents.map((p) => p.y)) + margin;
  const minY = -margin / 2;

  return {
    viewBox: `${fmt(minX)} ${fmt(-maxY)} ${fmt(maxX - minX)} ${fmt(maxY - minY)}`,
    viewX: [minX, maxX],
    transform: `scale(1,-1) translate(0 ${fmt(-groundY)}) rotate(${fmt(pitch / DEG)})`,
    parts,
    ground: `M${fmt(minX + margin - 120)} 0L${fmt(maxX - margin + 120)} 0`,
  };
}
