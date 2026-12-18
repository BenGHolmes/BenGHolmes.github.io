// The bike lab's data model and its export to the bike JSON format (see ../kinematics/bike.ts).
// Pure TypeScript, no DOM.

import type { Pt } from "./trace";

/**
 * What a member is, for export:
 * - frame: the fixed body. Its points export with fixed: true.
 * - link: a moving rigid body (rear triangle, rocker...). Exports as a group.
 * - shock: two points, the eyes. Exports as the shock.
 */
export type MemberKind = "frame" | "link" | "shock";

export interface Member {
  id: string;
  name: string;
  kind: MemberKind;
  color: string; // #rrggbb
  visible: boolean;
  /** Outline smoothing radius in image px. */
  smoothing: number;
}

/** A point clicked on the photo, in image px. Shared pivots belong to several members. */
export interface LabPoint {
  id: string;
  name: string;
  x: number;
  y: number;
  members: string[]; // member ids
  /** False for a marker: a cosmetic point (e.g. on the seatpost axis), not a pivot. Missing means true. */
  pivot?: boolean;
}

/** How image px map to frame-space mm. */
export interface Calibration {
  origin: string; // point id, usually the BB
  scaleA: string; // point ids and the real distance between them
  scaleB: string;
  scaleMm: number | null;
  /** Rotation applied after scaling, degrees, anticlockwise. */
  rotation: number;
  /** Tick when the photo shows the bike facing left, so x still points forward. */
  facesLeft: boolean;
}

export const emptyCalibration = (): Calibration => ({
  origin: "",
  scaleA: "",
  scaleB: "",
  scaleMm: null,
  rotation: 0,
  facesLeft: false,
});

/** Image px to mm: origin at the chosen point, y up, x forward. Null until calibrated. */
export function pxToMm(points: LabPoint[], cal: Calibration): ((p: Pt) => Pt) | null {
  const byId = new Map(points.map((p) => [p.id, p]));
  const o = byId.get(cal.origin),
    a = byId.get(cal.scaleA),
    b = byId.get(cal.scaleB);
  if (!o || !a || !b || !cal.scaleMm || a === b) return null;
  const px = Math.hypot(b.x - a.x, b.y - a.y);
  if (px === 0) return null;
  const k = cal.scaleMm / px;
  const flip = cal.facesLeft ? -1 : 1;
  const c = Math.cos((cal.rotation * Math.PI) / 180),
    s = Math.sin((cal.rotation * Math.PI) / 180);
  return (p) => {
    const x = (p.x - o.x) * k * flip;
    const y = -(p.y - o.y) * k;
    return { x: x * c - y * s, y: x * s + y * c };
  };
}

/** Lower snake_case, as the bike JSON uses for names. */
export const snake = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

export interface ExportResult {
  json: unknown;
  warnings: string[];
}

/**
 * Build the export. `outlines` are each member's smooth loops in image px. Coordinates are mm when
 * calibrated, otherwise image px (and a warning says so).
 */
export function buildExport(
  photoName: string,
  members: Member[],
  points: LabPoint[],
  outlines: Record<string, Pt[][]>,
  cal: Calibration,
  toPath: (loops: Pt[][], map: (p: Pt) => Pt) => string,
): ExportResult {
  const warnings: string[] = [];
  const toMm = pxToMm(points, cal);
  const map = toMm ?? ((p: Pt) => p);
  if (!toMm) warnings.push("Not calibrated: coordinates are image pixels, not mm.");

  // Body names as the bike format uses them: the frame member is always "frame".
  const memberName = new Map(members.map((m) => [m.id, m.kind === "frame" ? "frame" : snake(m.name)]));
  const kindOf = new Map(members.map((m) => [m.id, m.kind]));
  const pointName = new Map(points.map((p) => [p.id, snake(p.name)]));
  const round = (v: number) => Math.round(v * 10) / 10;
  const isPivot = (p: LabPoint) => p.pivot !== false;

  const seen = new Set<string>();
  for (const p of points) {
    const n = pointName.get(p.id)!;
    if (seen.has(n)) warnings.push(`Two points are called "${n}".`);
    seen.add(n);
    if (!p.members.length) warnings.push(`Point "${n}" is on no member.`);
  }
  if (!seen.has("rear_axle")) warnings.push('No point is called "rear_axle".');
  for (const m of members) {
    if (m.kind === "link" && /^link_\d+$/.test(memberName.get(m.id)!)) {
      warnings.push(`"${m.name}" still has its default name; it becomes the group name.`);
    }
  }

  // The origin (the BB) is (0, 0) in every bike and a derived point, so it isn't listed. The head
  // tube points go to geometry.head_tube, whether or not they're ticked as pivots.
  const HEAD_TUBE = ["head_tube_top", "head_tube_bottom"];
  const listed = points.filter(
    (p) => p.id !== cal.origin && pointName.get(p.id) !== "bb" && !HEAD_TUBE.includes(pointName.get(p.id)!),
  );
  const pivots = listed.filter(isPivot);
  const markers = listed.filter((p) => !isPivot(p));
  const xy = (p: LabPoint) => {
    const q = map(p);
    return { x: round(q.x), y: round(q.y) };
  };

  const headTube = HEAD_TUBE.map((n) => points.find((p) => pointName.get(p.id) === n));
  let headTubeOut: { top: [number, number]; bottom: [number, number] } | undefined;
  if (headTube[0] && headTube[1]) {
    const [t, b] = headTube.map((p) => xy(p!));
    headTubeOut = { top: [t.x, t.y], bottom: [b.x, b.y] };
  } else {
    warnings.push(
      'No "head_tube_top" and "head_tube_bottom" markers: the fork will be placed from the chart instead of the photo.',
    );
  }

  const bikePoints = pivots.map((p) => ({
    name: pointName.get(p.id)!,
    ...xy(p),
    fixed: p.members.some((m) => kindOf.get(m) === "frame"),
  }));

  // Marker points: cosmetic, carried by one body (seatpost axis, tube ends...).
  const extraPoints = markers.map((p) => {
    if (p.members.length !== 1) {
      warnings.push(`Marker "${pointName.get(p.id)}" should be on exactly one member; using the first.`);
    }
    return { name: pointName.get(p.id)!, ...xy(p), body: memberName.get(p.members[0]) ?? "frame" };
  });

  const membersPivots = (m: Member) =>
    pivots.filter((p) => p.members.includes(m.id)).map((p) => pointName.get(p.id)!);

  const groups = members
    .filter((m) => m.kind === "link")
    .map((m) => ({ name: memberName.get(m.id)!, points: membersPivots(m) }));
  for (const g of groups) if (g.points.length < 2) warnings.push(`Link "${g.name}" has fewer than 2 pivots.`);

  const shocks = members.filter((m) => m.kind === "shock");
  let shock: { name: string; points: string[] } | null = null;
  if (shocks.length !== 1) warnings.push(`Expected one shock member, found ${shocks.length}.`);
  if (shocks.length) {
    shock = { name: "shock", points: membersPivots(shocks[0]) };
    if (shock.points.length !== 2) {
      warnings.push(`The shock should have 2 pivots, it has ${shock.points.length}.`);
    }
  }

  // The site draws the shock from parameters, so only the frame and links need outlines.
  const outlineOut: Record<string, string> = {};
  for (const m of members) {
    const loops = outlines[m.id];
    if (m.kind === "shock") continue;
    if (loops?.length) outlineOut[memberName.get(m.id)!] = toPath(loops, map);
    else warnings.push(`"${m.name}" has no outline traced.`);
  }

  return {
    warnings,
    json: {
      source_photo: photoName,
      units: toMm ? "mm" : "px",
      note: "Exported from the bike lab. Copy points, groups and shock into the bike JSON, geometry.head_tube into its geometry, and appearance.extra_points and appearance.outlines into its appearance. Outlines are SVG path data in the same coordinates (y up), drawn with fill-rule evenodd.",
      points: bikePoints,
      groups,
      shock,
      geometry: { head_tube: headTubeOut },
      appearance: { extra_points: extraPoints, outlines: outlineOut },
    },
  };
}
