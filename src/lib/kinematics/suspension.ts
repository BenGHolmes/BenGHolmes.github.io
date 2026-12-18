// A light physics toy for dragging the bike: two degrees of freedom, shock travel s (0..stroke) and
// fork travel f (0..fork travel), each with a linear spring and a damper, and the grabbed point of the
// frame pulled towards the pointer by a stiff spring. Both tyres stay on flat ground, so (s, f) set the
// frame's height and pitch. Travel stops hard at top-out and bottom-out. Pure TypeScript, no DOM.
//
// Riding: bumpy ground (terrain.ts) scrolls under the bike. The frame stays where the drag puts it;
// each wheel follows the ground under it, so a bump of height h adds the shock or fork travel that
// lifts that axle by h with the frame held still. That part is kinematic (no wheel mass or tyre).
//
// This is a stand-in for the W3 physics: the springs are equal in fractional travel (half the shock's
// stroke takes the same push as half the fork's travel), and there is no rider mass, so the bike rests
// at top-out rather than at sag.

import type { BikeDefinition } from "./bike";
import { groundPitch, landmarks, steeringAxis, tyreRadius, type Vec } from "./drawing";
import { positionsAt, solveTravel, type TravelTable } from "./solver";
import { Terrain } from "./terrain";

/** Natural frequency of the unloaded suspension (rad/s) and its damping ratio. */
const OMEGA = 2 * Math.PI * 1.2;
const ZETA = 0.5;
/** Pointer spring relative to the suspension: about 5 mm of lag per 800 mm.unit of push. */
const POINTER_STIFFNESS = (OMEGA * OMEGA) / 800;
const POINTER_ZETA = 0.8;
const SUBSTEP = 0.002; // s
/** Riding speed, mm/s. */
export const RIDE_SPEED = 2000;

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

export class SuspensionSim {
  readonly table: TravelTable;
  readonly stroke: number;
  readonly forkTravel: number;
  readonly terrain = new Terrain();
  /** Fractional travel (0 = top-out, 1 = bottom-out) and its rate, for the shock (u) and fork (w). */
  u = 0;
  w = 0;
  du = 0;
  dw = 0;
  /** Extra travel from the ground under each wheel while riding (fractions, like u and w). */
  bumpU = 0;
  bumpW = 0;
  riding = false;
  /** Ground scrolled so far (mm). World X = ground-space x + offset. */
  offset = 0;
  /** Grabbed point in frame space and the pointer's ground-space height, or null when released. */
  private grab: { point: Vec; targetY: number } | null = null;

  private readonly bike: BikeDefinition;
  private readonly rearAxle: Vec[]; // rear axle per solved step
  private readonly frontAxle0: Vec;
  private readonly up: Vec;
  private readonly rearR: number;
  private readonly frontR: number;

  constructor(bike: BikeDefinition) {
    this.bike = bike;
    this.table = solveTravel(bike);
    this.stroke = this.table.travel[this.table.travel.length - 1] ?? 0;
    this.forkTravel = bike.geometry.fork.travel;
    const k = this.table.names.indexOf("rear_axle");
    this.rearAxle = this.table.positions.map((p) => ({ x: p[2 * k], y: p[2 * k + 1] }));
    this.frontAxle0 = landmarks(bike).get("front_axle")!;
    const { down } = steeringAxis(bike);
    this.up = { x: -down.x, y: -down.y };
    this.rearR = tyreRadius(bike.geometry.wheels.rear);
    this.frontR = tyreRadius(bike.geometry.wheels.front);
  }

  /** Total shock and fork travel as fractions: from the drag, plus the bumps. */
  get totalU(): number {
    return clamp01(this.u + this.bumpU);
  }

  get totalW(): number {
    return clamp01(this.w + this.bumpW);
  }

  get shockTravel(): number {
    return this.totalU * this.stroke;
  }

  get forkCompression(): number {
    return this.totalW * this.forkTravel;
  }

  /** Solved linkage points at the current shock travel. */
  points(): Map<string, Vec> {
    return positionsAt(this.table, this.shockTravel);
  }

  /** Where the frame is drawn: BB height above the ground line and pitch (rad). Set by the drag only. */
  get placement(): { y: number; pitch: number } {
    const { pitch, lift } = this.frame(this.u, this.w);
    return { y: -lift, pitch };
  }

  /** Rear axle in frame space at shock fraction u. */
  private rearAt(u: number): Vec {
    const t = this.table.travel;
    const s = clamp01(u) * this.stroke;
    let i = 0;
    while (i < t.length - 2 && t[i + 1] < s) i++;
    const j = Math.min(i + 1, t.length - 1);
    const f = j === i ? 0 : (s - t[i]) / (t[j] - t[i]);
    const [a, b] = [this.rearAxle[i], this.rearAxle[j]];
    return { x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y) };
  }

  private frontAt(w: number): Vec {
    const fork = clamp01(w) * this.forkTravel;
    return { x: this.frontAxle0.x + fork * this.up.x, y: this.frontAxle0.y + fork * this.up.y };
  }

  /** Frame pitch and lift with both tyres on flat ground at shock and fork fractions u, w. */
  private frame(u: number, w: number): { pitch: number; lift: number } {
    const rear = this.rearAt(u);
    const pitch = groundPitch(
      this.bike,
      new Map([
        ["rear_axle", rear],
        ["front_axle", this.frontAt(w)],
      ]),
    );
    const lift = Math.sin(pitch) * rear.x + Math.cos(pitch) * rear.y - this.rearR;
    return { pitch, lift };
  }

  /** Frame space to ground space (ground at y = 0, x forward) for shock and fork fractions u, w. */
  frameToGround(u: number, w: number): (p: Vec) => Vec {
    const { pitch, lift } = this.frame(u, w);
    const [c, sn] = [Math.cos(pitch), Math.sin(pitch)];
    return (p) => ({ x: c * p.x - sn * p.y, y: sn * p.x + c * p.y - lift });
  }

  /** Grab a frame-space point; `pointerY` is the pointer's height in ground space. */
  startDrag(point: Vec, pointerY: number) {
    const y = this.frameToGround(this.u, this.w)(point).y;
    this.grab = { point, targetY: y };
    this.dragOffset = y - pointerY; // so a grab slightly off the frame doesn't jump
  }

  private dragOffset = 0;

  moveDrag(pointerY: number) {
    if (this.grab) this.grab.targetY = pointerY + this.dragOffset;
  }

  endDrag() {
    this.grab = null;
  }

  get dragging(): boolean {
    return this.grab !== null;
  }

  /** True when not riding, released and settled at top-out, so the animation can stop. */
  get atRest(): boolean {
    return (
      !this.riding &&
      !this.grab &&
      this.u < 1e-4 &&
      this.w < 1e-4 &&
      Math.abs(this.du) < 1e-3 &&
      Math.abs(this.dw) < 1e-3
    );
  }

  /** Advance by dt seconds. */
  step(dt: number) {
    const k = OMEGA * OMEGA;
    const c = 2 * ZETA * OMEGA;
    dt = Math.min(dt, 0.05);
    for (let left = dt; left > 1e-9; left -= SUBSTEP) {
      const h = Math.min(SUBSTEP, left);
      let au = -k * this.u - c * this.du;
      let aw = -k * this.w - c * this.dw;
      if (this.grab) {
        // Height of the grabbed point and its gradient with respect to u and w.
        const e = 1e-4;
        const y = (u: number, w: number) => this.frameToGround(u, w)(this.grab!.point).y;
        const y0 = y(this.u, this.w);
        const gu = (y(this.u + e, this.w) - y(this.u - e, this.w)) / (2 * e);
        const gw = (y(this.u, this.w + e) - y(this.u, this.w - e)) / (2 * e);
        const g = Math.max(Math.hypot(gu, gw), 1);
        const err = y0 - this.grab.targetY;
        const yRate = gu * this.du + gw * this.dw;
        const cp = (2 * POINTER_ZETA * Math.sqrt(POINTER_STIFFNESS)) / g;
        const force = POINTER_STIFFNESS * err + cp * yRate;
        au -= force * gu;
        aw -= force * gw;
      }
      this.du += au * h;
      this.dw += aw * h;
      this.u += this.du * h;
      this.w += this.dw * h;
      // Hard stops at top-out and bottom-out.
      if (this.u < 0) [this.u, this.du] = [0, Math.max(this.du, 0)];
      if (this.u > 1) [this.u, this.du] = [1, Math.min(this.du, 0)];
      if (this.w < 0) [this.w, this.dw] = [0, Math.max(this.dw, 0)];
      if (this.w > 1) [this.w, this.dw] = [1, Math.min(this.dw, 0)];
    }
    if (this.riding) this.offset += RIDE_SPEED * dt;
    this.followGround();
  }

  /**
   * Set the extra travel that puts each wheel on the ground under it, with the frame held where the
   * drag put it. Solved with a few Newton steps on the axle's ground height.
   */
  private followGround() {
    if (!this.riding && this.offset === 0) return;
    const toGround = this.frameToGround(this.u, this.w);
    const solve = (base: number, axleAt: (x: number) => Vec, r: number) => {
      const lift0 = toGround(axleAt(base)).y; // axle height above its top-out-on-flat position
      let extra = 0;
      for (let i = 0; i < 3; i++) {
        const axle = toGround(axleAt(base + extra));
        const target = lift0 + this.terrain.wheelLift(axle.x + this.offset, r);
        const e = 1e-3;
        const rate = (toGround(axleAt(base + extra + e)).y - toGround(axleAt(base + extra - e)).y) / (2 * e);
        if (rate <= 0) break;
        extra += (target - axle.y) / rate;
        extra = Math.min(Math.max(extra, 0), 1 - base);
      }
      return extra;
    };
    this.bumpU = solve(this.u, (u) => this.rearAt(u), this.rearR);
    this.bumpW = solve(this.w, (w) => this.frontAt(w), this.frontR);
  }
}
