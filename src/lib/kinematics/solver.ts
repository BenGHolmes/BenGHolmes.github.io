// Linkage solver: a port of `solve_kinematics_distance` in the Python kinematics repo
// (src/kinematics/kinematics_solver.py). Pure TypeScript, no DOM.
//
// Unknowns are the free points' positions, x = [f0.x, f0.y, ..., fK.x, fK.y]. Every pair of points in
// a group is a rigid member, and the shock is one more member whose length is driven. Each member from
// a to b with length L gives one equation
//     ((b.x - a.x)^2 + (b.y - a.y)^2 - L^2) / 2 = 0
// with Jacobian row -(b - a) in a's columns and +(b - a) in b's columns (fixed points have none).
// Newton-Raphson solves each step, starting from the previous step's solution (continuation), which
// keeps it on the physically correct assembly.
//
// TODO (K1/W1): check against fixtures exported from Python. Until then this is a straight port.

import type { BikeDefinition } from "./bike";

export type SolveStatus = "ok" | "singular" | "not converged" | "flipped";

export interface Linkage {
  names: string[];
  fixed: boolean[];
  start: Float64Array; // [x0, y0, x1, y1, ...] at top-out
  a: number[]; // member start point index; the shock is the last member
  b: number[];
}

export interface TravelTable {
  status: SolveStatus;
  /** Shock travel at each solved step (mm), from 0 at top-out. Ends early if the solve failed. */
  travel: number[];
  /** Point positions at each step, [x0, y0, x1, y1, ...] in frame space. */
  positions: Float64Array[];
  names: string[];
}

export function buildLinkage(bike: BikeDefinition): Linkage {
  const names = bike.points.map((p) => p.name);
  const index = new Map(names.map((n, i) => [n, i]));
  const a: number[] = [];
  const b: number[] = [];
  for (const group of bike.groups) {
    for (let i = 0; i < group.points.length; i++) {
      for (let j = i + 1; j < group.points.length; j++) {
        a.push(index.get(group.points[i])!);
        b.push(index.get(group.points[j])!);
      }
    }
  }
  a.push(index.get(bike.shock.points[0])!);
  b.push(index.get(bike.shock.points[1])!);
  const start = new Float64Array(bike.points.flatMap((p) => [p.x, p.y]));
  return { names, fixed: bike.points.map((p) => p.fixed), start, a, b };
}

/**
 * Least-squares solve of J dx = r: Gaussian elimination with partial pivoting on the normal
 * equations when J has more rows than columns (groups of 4+ points), directly when it is square.
 * Returns null if the matrix is singular.
 */
export function linearSolve(J: number[][], r: number[]): number[] | null {
  const rows = J.length;
  const n = J[0].length;
  let A: number[][];
  let rhs: number[];
  if (rows === n) {
    A = J.map((row) => row.slice());
    rhs = r.slice();
  } else {
    A = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => J.reduce((s, row) => s + row[i] * row[j], 0)),
    );
    rhs = Array.from({ length: n }, (_, i) => J.reduce((s, row, k) => s + row[i] * r[k], 0));
  }
  const scaleMax = Math.max(...A.map((row) => Math.max(...row.map(Math.abs))), 1e-300);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let i = col + 1; i < n; i++) if (Math.abs(A[i][col]) > Math.abs(A[pivot][col])) pivot = i;
    if (Math.abs(A[pivot][col]) < 1e-12 * scaleMax) return null;
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [rhs[col], rhs[pivot]] = [rhs[pivot], rhs[col]];
    for (let i = col + 1; i < n; i++) {
      const f = A[i][col] / A[col][col];
      if (f === 0) continue;
      for (let j = col; j < n; j++) A[i][j] -= f * A[col][j];
      rhs[i] -= f * rhs[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = rhs[i];
    for (let j = i + 1; j < n; j++) s -= A[i][j] * x[j];
    x[i] = s / A[i][i];
  }
  return x;
}

/** Twice the signed area of each 3+-point group's first three points (sign = assembly handedness). */
function groupSigns(bike: BikeDefinition, names: string[], pos: Float64Array): number[] {
  const at = (n: string) => names.indexOf(n);
  return bike.groups
    .filter((g) => g.points.length >= 3)
    .map((g) => {
      const [p, q, r] = g.points.slice(0, 3).map(at);
      const cross =
        (pos[2 * q] - pos[2 * p]) * (pos[2 * r + 1] - pos[2 * p + 1]) -
        (pos[2 * q + 1] - pos[2 * p + 1]) * (pos[2 * r] - pos[2 * p]);
      return Math.sign(cross);
    });
}

/**
 * Solve the linkage through the shock's stroke in steps of `step` mm of shock travel. Never throws:
 * if a step fails, the table stops there and `status` says why.
 */
export function solveTravel(bike: BikeDefinition, step = 0.25, tol = 1e-6, maxIter = 50): TravelTable {
  const link = buildLinkage(bike);
  const free = link.fixed.flatMap((f, i) => (f ? [] : [i]));
  const col = link.fixed.map(() => -1);
  free.forEach((p, k) => (col[p] = 2 * k));
  const nVars = 2 * free.length;
  const nMembers = link.a.length;

  const pos = link.start.slice();
  const lengthsSq = link.a.map((a, m) => {
    const b = link.b[m];
    return (pos[2 * b] - pos[2 * a]) ** 2 + (pos[2 * b + 1] - pos[2 * a + 1]) ** 2;
  });
  const shockLength0 = Math.sqrt(lengthsSq[nMembers - 1]);
  const signs0 = groupSigns(bike, link.names, pos);

  const stroke = bike.shock.stroke;
  const travels: number[] = [];
  for (let t = 0; t < stroke; t += step) travels.push(t);
  travels.push(stroke);

  const out: TravelTable = { status: "ok", travel: [], positions: [], names: link.names };
  if (nMembers < nVars) return { ...out, status: "singular" };

  for (const travel of travels) {
    lengthsSq[nMembers - 1] = (shockLength0 - travel) ** 2;
    let converged = false;
    for (let iter = 0; iter < maxIter; iter++) {
      const J = Array.from({ length: nMembers }, () => new Array<number>(nVars).fill(0));
      const r = new Array<number>(nMembers);
      for (let m = 0; m < nMembers; m++) {
        const a = link.a[m];
        const b = link.b[m];
        const dx = pos[2 * b] - pos[2 * a];
        const dy = pos[2 * b + 1] - pos[2 * a + 1];
        r[m] = 0.5 * (dx * dx + dy * dy - lengthsSq[m]);
        if (col[a] >= 0) {
          J[m][col[a]] = -dx;
          J[m][col[a] + 1] = -dy;
        }
        if (col[b] >= 0) {
          J[m][col[b]] = dx;
          J[m][col[b] + 1] = dy;
        }
      }
      const delta = linearSolve(J, r);
      if (!delta) return { ...out, status: "singular" };
      let biggest = 0;
      free.forEach((p, k) => {
        pos[2 * p] -= delta[2 * k];
        pos[2 * p + 1] -= delta[2 * k + 1];
        biggest = Math.max(biggest, Math.abs(delta[2 * k]), Math.abs(delta[2 * k + 1]));
      });
      if (biggest < tol) {
        converged = true;
        break;
      }
    }
    if (!converged) return { ...out, status: "not converged" };
    if (groupSigns(bike, link.names, pos).some((s, i) => s !== signs0[i]))
      return { ...out, status: "flipped" };
    out.travel.push(travel);
    out.positions.push(pos.slice());
  }
  return out;
}

/** Point positions at any shock travel, interpolated linearly between solved steps. */
export function positionsAt(table: TravelTable, travel: number): Map<string, { x: number; y: number }> {
  const t = table.travel;
  const last = t.length - 1;
  const s = Math.min(Math.max(travel, 0), t[last]);
  let i = 0;
  while (i < last - 1 && t[i + 1] < s) i++;
  const j = Math.min(i + 1, last);
  const f = j === i ? 0 : (s - t[i]) / (t[j] - t[i]);
  const [p, q] = [table.positions[i], table.positions[j]];
  return new Map(
    table.names.map((n, k) => [
      n,
      { x: p[2 * k] + f * (q[2 * k] - p[2 * k]), y: p[2 * k + 1] + f * (q[2 * k + 1] - p[2 * k + 1]) },
    ]),
  );
}
