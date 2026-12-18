// The bike definition format. One JSON file per bike in ./bikes/ is the source of truth for both
// this site and (later) the Python package.
//
// Units are mm and degrees. Coordinates are in frame space: the BB is at (0, 0), x points forward,
// y points up, and the frame is oriented as in the manufacturer's geometry chart (stack and reach).
// All coordinates describe the bike at top-out (shock fully extended).

export interface Point {
  name: string;
  x: number;
  y: number;
  fixed: boolean;
}

export interface Group {
  name: string;
  points: string[];
}

export interface Shock {
  name: string;
  points: [string, string];
  stroke: number;
}

export interface Wheel {
  bead_diameter: number; // 622 for 29", 584 for 27.5"
  tyre_width: number; // the tyre's height is taken to equal its width
}

/** Facts from the manufacturer's geometry chart. These will be used by the maths (K3), not just drawing. */
export interface FrameGeometry {
  reach: number;
  stack: number;
  head_angle: number;
  head_tube_length: number;
  seat_angle_actual: number;
  seat_tube_length: number;
  fork: { axle_to_crown: number; offset: number; travel: number };
  wheels: { front: Wheel; rear: Wheel };
  /**
   * Traced steering axis, from the bike lab: the centres of the top of the head tube (where the
   * steerer leaves it) and the bottom (where the fork crown sits). When given, the fork, front wheel
   * and cockpit hang off this axis, and reach, stack, head_angle and head_tube_length above are only
   * used as a check. Without it, the head tube is placed from those chart numbers.
   */
  head_tube?: { top: [number, number]; bottom: [number, number] };
}

/** A shape drawn on a rigid body: a tube between two points, or a rounded plate around several. */
export type Shape = { tube: [string, string]; width: number } | { plate: string[]; radius: number };

/** Drawing-only data. None of this affects the kinematics. */
export interface Appearance {
  /** Cosmetic points, each carried by one rigid body ("frame" or a group name). */
  extra_points: { name: string; x: number; y: number; body: string }[];
  /**
   * Outlines per body ("frame" or a group name), in frame space (mm, y up), drawn with fill-rule
   * evenodd so holes show. Either closed loops of control points that a smooth curve passes through
   * (made from a bike lab tracing by scripts/smooth-outlines.ts), or raw SVG path data as the bike
   * lab (/dev/bike-lab/) exports it. A body with an outline is drawn from it and its `bodies`
   * shapes are ignored.
   */
  outlines?: Record<string, string | [number, number][][]>;
  /** Shapes per body, for bodies without an outline. A group with neither is drawn as a rounded plate around its points. */
  bodies?: Record<string, Shape[]>;
  shock: { can_end: string; can_diameter: number; body_diameter: number; eye_radius: number };
  rider: {
    /** Two points on the seat tube's upper section; the post slides out of the second one. */
    seatpost_axis: [string, string];
    /** Post showing above the collar, to the saddle clamp. */
    seatpost_exposed: number;
    spacers: number;
    stem_length: number;
    bar_rise: number;
  };
  rotors: { front: number; rear: number };
}

export interface BikeDefinition {
  name: string;
  title: string;
  sources: string[];
  points: Point[];
  groups: Group[];
  shock: Shock;
  geometry: FrameGeometry;
  appearance: Appearance;
}

/** Points the drawing code derives from the geometry chart; shapes may refer to them by name. */
export const DERIVED_POINTS = ["bb", "head_tube_top", "head_tube_bottom", "seat_tube_top", "front_axle"];

/**
 * Check that every name a bike refers to exists. Runs at build time, so a typo in a bike file fails
 * the build with a clear message instead of drawing something wrong.
 */
export function checkBike(bike: BikeDefinition): BikeDefinition {
  const fail = (msg: string) => {
    throw new Error(`Bike "${bike.name}": ${msg}`);
  };
  const names = new Set<string>();
  for (const name of [
    ...bike.points.map((p) => p.name),
    ...bike.appearance.extra_points.map((p) => p.name),
    ...DERIVED_POINTS,
  ]) {
    if (names.has(name)) fail(`point name "${name}" is used twice`);
    names.add(name);
  }
  if (!names.has("rear_axle")) fail('needs a point named "rear_axle"');

  const bodies = new Set(["frame", ...bike.groups.map((g) => g.name)]);
  const need = (name: string, where: string) => {
    if (!names.has(name)) fail(`${where} uses point "${name}", which doesn't exist`);
  };
  bike.groups.forEach((g) => g.points.forEach((p) => need(p, `group "${g.name}"`)));
  bike.shock.points.forEach((p) => need(p, "the shock"));
  need(bike.appearance.shock.can_end, "appearance.shock.can_end");
  bike.appearance.rider.seatpost_axis.forEach((p) => need(p, "appearance.rider.seatpost_axis"));
  for (const p of bike.appearance.extra_points) {
    if (!bodies.has(p.body)) fail(`extra point "${p.name}" is on unknown body "${p.body}"`);
  }
  for (const body of Object.keys(bike.appearance.outlines ?? {})) {
    if (!bodies.has(body)) fail(`appearance.outlines has unknown body "${body}"`);
  }
  for (const [body, shapes] of Object.entries(bike.appearance.bodies ?? {})) {
    if (!bodies.has(body)) fail(`appearance.bodies has unknown body "${body}"`);
    for (const shape of shapes) {
      const pts = "tube" in shape ? shape.tube : shape.plate;
      pts.forEach((p) => need(p, `a shape on "${body}"`));
    }
  }
  return bike;
}
