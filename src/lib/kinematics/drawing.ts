// Turns a bike definition into SVG paths. Pure functions, no DOM.
//
// Everything is built in frame space (mm, y up). The returned `transform` flips y for SVG and
// pitches the frame so both tyres sit on the ground, which matters for mixed wheel sizes.
//
// Currently draws top-out only. To animate later, pass solved point positions instead of the
// top-out ones, and move each cosmetic point with the rigid body that carries it.

import type { BikeDefinition, Shape } from "./bike";

export interface Vec {
  x: number;
  y: number;
}

/** One SVG path. `cls` selects its colours in the component's CSS. */
export interface Part {
  d: string;
  cls: string;
}

export interface BikeDrawing {
  viewBox: string;
  transform: string;
  parts: Part[];
}

const CHAIN_PITCH = 12.7;
const DEG = Math.PI / 180;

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

/** Pitch radius of a sprocket for a standard 1/2" chain. */
export const sprocketRadius = (teeth: number) => CHAIN_PITCH / (2 * Math.sin(Math.PI / teeth));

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

/** A circle the chain wraps around, clockwise or counter-clockwise (y up). */
interface Sprocket {
  c: Vec;
  r: number;
  ccw: boolean;
}

/**
 * Closed belt around sprockets, in order. Each straight run is the common tangent between two
 * neighbours; with signed radius rho (+r clockwise), the run direction t solves
 * c2 - c1 = L t + (rho2 - rho1) right(t).
 */
export function beltPath(sprockets: Sprocket[]): string {
  const n = sprockets.length;
  const rho = (s: Sprocket) => (s.ccw ? -s.r : s.r);
  const leave: Vec[] = [];
  const arrive: Vec[] = [];
  sprockets.forEach((a, i) => {
    const b = sprockets[(i + 1) % n];
    const d = sub(b.c, a.c);
    const delta = rho(b) - rho(a);
    const dd = d.x * d.x + d.y * d.y;
    const L = Math.sqrt(Math.max(dd - delta * delta, 0));
    const t = scale(sub(scale(d, L), scale(right(d), delta)), 1 / dd);
    leave[i] = sub(a.c, scale(right(t), rho(a)));
    arrive[(i + 1) % n] = sub(b.c, scale(right(t), rho(b)));
  });
  let path = `M${pt(leave[0])}`;
  for (let k = 1; k <= n; k++) {
    const i = k % n;
    const s = sprockets[i];
    const a0 = Math.atan2(arrive[i].y - s.c.y, arrive[i].x - s.c.x);
    const a1 = Math.atan2(leave[i].y - s.c.y, leave[i].x - s.c.x);
    const sweep = (((s.ccw ? a1 - a0 : a0 - a1) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    path += `L${pt(arrive[i])}A${fmt(s.r)} ${fmt(s.r)} 0 ${sweep > Math.PI ? 1 : 0} ${s.ccw ? 1 : 0} ${pt(leave[i])}`;
  }
  return path + "Z";
}

// ---------- Bike ----------

/** Every named point in frame space: linkage points, cosmetic points and chart-derived landmarks. */
export function landmarks(bike: BikeDefinition): Map<string, Vec> {
  const g = bike.geometry;
  const pts = new Map<string, Vec>();
  for (const p of [...bike.points, ...bike.appearance.extra_points]) pts.set(p.name, vec(p.x, p.y));

  const down = vec(Math.cos(g.head_angle * DEG), -Math.sin(g.head_angle * DEG)); // along the steering axis
  const forward = vec(-down.y, down.x); // perpendicular to the steering axis
  const htTop = vec(g.reach, g.stack);
  const htBottom = add(htTop, scale(down, g.head_tube_length));
  const seatDir = vec(-Math.cos(g.seat_angle_actual * DEG), Math.sin(g.seat_angle_actual * DEG));

  pts.set("bb", vec(0, 0));
  pts.set("head_tube_top", htTop);
  pts.set("head_tube_bottom", htBottom);
  pts.set("seat_tube_top", scale(seatDir, g.seat_tube_length));
  pts.set("front_axle", add(htBottom, add(scale(down, g.fork.axle_to_crown), scale(forward, g.fork.offset))));
  return pts;
}

const tyreRadius = (w: { bead_diameter: number; tyre_width: number }) => w.bead_diameter / 2 + w.tyre_width;

export function drawBike(bike: BikeDefinition): BikeDrawing {
  const g = bike.geometry;
  const look = bike.appearance;
  const pts = landmarks(bike);
  const at = (name: string) => pts.get(name)!;
  const parts: Part[] = [];
  const push = (cls: string, d: string) => parts.push({ cls, d });

  const down = vec(Math.cos(g.head_angle * DEG), -Math.sin(g.head_angle * DEG));
  const up = scale(down, -1);
  const forward = vec(-down.y, down.x);
  const rearAxle = at("rear_axle");
  const frontAxle = at("front_axle");
  const rearR = tyreRadius(g.wheels.rear);
  const frontR = tyreRadius(g.wheels.front);

  // Pitch the frame so both tyres touch flat ground.
  const span = sub(frontAxle, rearAxle);
  const pitch = Math.asin((frontR - rearR) / length(span)) - Math.atan2(span.y, span.x);
  const groundY = rotate(rearAxle, pitch).y - rearR;

  /** Draw shapes as one silhouette: all outlines first, then all fills on top. */
  const body = (cls: string, paths: string[]) => {
    paths.forEach((d) => push(`${cls} outline`, d));
    paths.forEach((d) => push(`${cls} fill`, d));
  };
  // Frame tubes have flat ends; an end on a pivot gets a round boss, since pivots are round.
  const pivots = new Set(bike.points.map((p) => p.name));
  const shapePaths = (s: Shape): string[] => {
    if ("plate" in s) return [platePath(s.plate.map(at), s.radius)];
    const [a, b] = s.tube;
    const bosses = s.tube.filter((p) => pivots.has(p)).map((p) => circlePath(at(p), s.width / 2));
    return [barPath(at(a), at(b), s.width), ...bosses];
  };

  // Ground (level in ground coordinates, so rotated back into frame space) and wheels.
  const groundEnds = [rearAxle.x - rearR - 150, frontAxle.x + frontR + 150];
  push("ground", `M${groundEnds.map((x) => pt(rotate(vec(x, groundY), -pitch))).join("L")}`);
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
  const crownTop = at("head_tube_bottom");
  const crownBottom = add(crownTop, scale(down, 30));
  const legBottom = add(crownTop, scale(down, g.fork.axle_to_crown));
  const lowersTop = add(legBottom, scale(up, 330));
  body("fork", [
    barPath(crownTop, crownBottom, 64),
    barPath(crownBottom, lowersTop, 36),
    platePath([lowersTop, legBottom], 23),
    platePath([legBottom, frontAxle], 20),
  ]);

  // Seatpost and saddle (a dropper, with its collar at the top of the seat tube).
  // The post slides along the line from seatpost_axis[0] to the collar at seatpost_axis[1].
  const [postBase, collar] = look.rider.seatpost_axis.map(at);
  const postDir = scale(sub(collar, postBase), 1 / length(sub(collar, postBase)));
  const clamp = add(collar, scale(postDir, look.rider.seatpost_exposed));
  body("part", [
    tubePath(collar, clamp, 31.6),
    barPath(add(collar, scale(postDir, -10)), add(collar, scale(postDir, 22)), 40),
    platePath([add(clamp, vec(-125, 30)), add(clamp, vec(140, 24)), add(clamp, vec(0, 16))], 11),
  ]);

  // Cockpit: spacers and steerer, stem perpendicular to the steerer, then the bar rising to the grip.
  const stemAt = add(at("head_tube_top"), scale(up, 10 + look.rider.spacers + 20));
  const barClamp = add(stemAt, scale(forward, look.rider.stem_length));
  const grip = add(barClamp, vec(-35, look.rider.bar_rise));
  body("part", [
    tubePath(at("head_tube_top"), add(at("head_tube_top"), scale(up, 10 + look.rider.spacers + 40)), 36),
    tubePath(stemAt, barClamp, 38),
    tubePath(barClamp, grip, 24),
    circlePath(barClamp, 19),
  ]);

  // Frame and every linkage group: the traced outline if there is one, else the shapes, else a
  // rounded plate around the group's points. The shock is always drawn from parameters below.
  const shapesFor = (name: string, points: string[]): string[] => {
    const traced = look.outlines?.[name];
    if (traced) return [traced];
    return look.bodies?.[name]?.flatMap(shapePaths) ?? (points.length ? [platePath(points.map(at), 16)] : []);
  };
  body("frame", shapesFor("frame", []));

  // Shock: damper body between the eyes, air can from the can end.
  const [s0, s1] = bike.shock.points.map(at);
  const canEnd = look.shock.can_end === bike.shock.points[0] ? s0 : s1;
  const otherEnd = canEnd === s0 ? s1 : s0;
  const shockLen = length(sub(otherEnd, canEnd));
  const shockDir = scale(sub(otherEnd, canEnd), 1 / shockLen);
  const canLength = shockLen - bike.shock.stroke - 2 * look.shock.eye_radius;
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

  for (const group of bike.groups) body("link", shapesFor(group.name, group.points));

  // Drivetrain: cassette, chain, derailleur, chainring and crank.
  const dt = look.drivetrain;
  const [mount, upper, lower] = [
    dt.derailleur.mount,
    dt.derailleur.upper_pulley,
    dt.derailleur.lower_pulley,
  ].map(([x, y]) => vec(x, y));
  const pulleyR = sprocketRadius(dt.pulley_teeth);
  const ringR = sprocketRadius(dt.chainring_teeth);
  for (const teeth of dt.cassette_teeth) push("cassette", circlePath(rearAxle, sprocketRadius(teeth)));
  const chain = beltPath([
    { c: at("bb"), r: ringR, ccw: true },
    { c: rearAxle, r: sprocketRadius(dt.gear_teeth), ccw: true },
    { c: upper, r: pulleyR, ccw: false },
    { c: lower, r: pulleyR + 4, ccw: true },
  ]);
  push("chain", chain);
  push("chain-links", chain);
  body("derailleur", [
    tubePath(rearAxle, mount, 22),
    tubePath(mount, upper, 26),
    platePath([upper, lower], pulleyR + 10),
  ]);
  push("pulley", circlePath(upper, pulleyR));
  push("pulley", circlePath(lower, pulleyR + 4));

  const crankEnd = vec(dt.crank_length, 0);
  body("crank", [
    circlePath(at("bb"), ringR + 6),
    tubePath(scale(crankEnd, -1), crankEnd, 30),
    tubePath(add(crankEnd, vec(-45, 0)), add(crankEnd, vec(45, 0)), 18),
    tubePath(sub(vec(-45, 0), crankEnd), sub(vec(45, 0), crankEnd), 18),
  ]);
  push("chainring-teeth", circlePath(at("bb"), ringR));

  // Pivots last, so they sit on top. Fixed (frame) pivots are drawn filled.
  for (const p of bike.points) push(p.fixed ? "pivot fixed" : "pivot", circlePath(vec(p.x, p.y), 7));
  push("pivot fixed", circlePath(at("bb"), 10));

  // View box: everything in ground coordinates, then flipped for SVG's y-down axis.
  const ground = (p: Vec) => rotate(p, pitch);
  const extents = [
    ground(add(rearAxle, vec(-rearR, 0))),
    ground(add(frontAxle, vec(frontR, 0))),
    ground(add(clamp, vec(0, 60))),
    ground(add(grip, vec(0, 30))),
  ];
  const margin = 30;
  const minX = Math.min(...extents.map((p) => p.x)) - margin;
  const maxX = Math.max(...extents.map((p) => p.x)) + margin;
  const maxY = Math.max(...extents.map((p) => p.y)) + margin;
  const minY = groundY - margin / 2;

  return {
    viewBox: `${fmt(minX)} ${fmt(-maxY)} ${fmt(maxX - minX)} ${fmt(maxY - minY)}`,
    transform: `scale(1,-1) rotate(${fmt(pitch / DEG)})`,
    parts,
  };
}
