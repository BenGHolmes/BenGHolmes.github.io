// Endless bumpy ground for the bike to ride over: small, smooth noise (no big rocks), so the wheels
// move a little while the frame stays put. Pure TypeScript, no DOM.
//
// Heights are in mm (0 to `amplitude`) along a world coordinate X (mm). The noise is a sum of three
// layers of smoothed random values (value noise) at different wavelengths, seeded so it repeats.

/** Random value in [0, 1) for an integer lattice index, from a seeded integer hash. */
function hash(i: number, seed: number): number {
  let h = Math.imul(i ^ (seed * 0x9e3779b1), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smoothly interpolated random values on a lattice of spacing `wavelength` (mm). */
function valueNoise(X: number, wavelength: number, seed: number): number {
  const t = X / wavelength;
  const i = Math.floor(t);
  const f = t - i;
  const s = f * f * (3 - 2 * f); // smoothstep, so there are no corners
  return hash(i, seed) * (1 - s) + hash(i + 1, seed) * s;
}

/** Layers of the noise: wavelength (mm) and weight (weights sum to 1). */
const LAYERS: [number, number][] = [
  [700, 0.45],
  [250, 0.35],
  [90, 0.2],
];

export class Terrain {
  constructor(
    private readonly seed = 7,
    /** Highest bump, mm. */
    readonly amplitude = 20,
  ) {}

  /** Ground height at X, between 0 and `amplitude`. */
  height(X: number): number {
    let h = 0;
    LAYERS.forEach(([wavelength, weight], k) => (h += weight * valueNoise(X, wavelength, this.seed + k)));
    return this.amplitude * h;
  }

  /**
   * How far a wheel of radius r centred above X must sit above the ground line to clear the ground:
   * the highest point of the ground, seen through the tyre's round profile.
   */
  wheelLift(X: number, r: number, step = 5): number {
    let lift = 0;
    const span = Math.min(r, 200); // further out the tyre is well clear of 20 mm bumps
    for (let dx = -span; dx <= span; dx += step) {
      lift = Math.max(lift, this.height(X + dx) - (r - Math.sqrt(r * r - dx * dx)));
    }
    return lift;
  }
}
