# Plan: personal website + interactive suspension kinematics widget

Living document. Agents: read this fully before starting work, and update **Status** and the
**Decisions log** at the end of every session.

## Goal

A simple personal site at `https://bengholmes.github.io`:

- Resume.
- Write-ups on personal projects (Markdown).
- One write-up for the bike suspension kinematics solver, with an embedded interactive widget.

The owner is not a front-end developer. Keep the site boring and low-maintenance; put the
complexity in one self-contained widget.

## Repos

| Repo | Local path | Role |
|---|---|---|
| `BenGHolmes/BenGHolmes.github.io` (this repo, public, Pages enabled) | `C:\Users\7benh\Documents\BenGHolmes.github.io` | Website and widget (TypeScript) |
| `BenGHolmes/kinematics` (private) | `C:\Users\7benh\Documents\kinematics` | Python reference solver and research tooling. **Source of truth for the math.** |

Python is never shipped to the browser. The widget re-implements the solver in TypeScript and is
checked against JSON fixtures exported from the Python package.

## Widget features (target)

1. Dropdown of pre-configured bikes.
2. Selecting a bike plots its linkage.
3. **Play** animates through the travel (shock-driven). Or **grab the frame and drag** it up/down to
   compress the rear shock and fork, like a light physics sim (springs back to sag on release).
4. **Edit** mode: drag pivot points to change the geometry.
5. Curves on the right: leverage ratio (LR), anti-rise (AR), anti-squat (AS), etc.
6. **Optimize**: pick target curves for LR/AR/AS, click run, and an optimizer moves pivots to match.
   Time-bounded, runs in the background (Web Worker) so the user can keep playing.

## Architecture

### Website: Astro, deployed to GitHub Pages via GitHub Actions

- Resume and write-ups are Markdown/MDX pages.
- The widget is an Astro "island": interactive only on the solver write-up page.
- Deploy: GitHub Actions builds Astro and publishes to Pages. Pages source is set to
  "GitHub Actions" (switched 2026-12-17).

### Widget stack

| Layer | Choice | Notes |
|---|---|---|
| UI | Svelte + TypeScript | Supported directly as an Astro island. |
| Linkage drawing | Plain SVG + pointer events | No library needed for dragging. |
| Curves | uPlot (fast live updates) or Chart.js (easier styling) | Decide at W2. |
| Solver / metrics / optimizer | Plain TypeScript, no DOM | Pure functions, unit-tested, runs in a Web Worker. |
| Tests | Vitest | Solver parity against Python fixtures. |

Suggested layout inside this repo:

```
src/
  pages/                       Astro pages (index, resume, projects/...)
  content/projects/            Markdown/MDX write-ups
  components/suspension/       Svelte widget components
  lib/kinematics/              Pure TS: model, solver, metrics, optimizer
  lib/kinematics/fixtures/     JSON exported from the Python repo (bikes + expected solver output)
```

### Data format (shared between Python and TS)

Bike definitions as JSON, units mm, coordinates in frame space (frame fixed, x forward, y up). The
starting geometry is **top-out** (shock fully extended).

```json
{
  "name": "propain_tyee",
  "points": [{"name": "rear_axle", "x": -443.1, "y": 40.8, "fixed": false}],
  "groups": [{"name": "rear_triangle", "points": ["horst_pivot", "seatstay_pivot", "rear_axle"]}],
  "shock": {"name": "shock", "points": ["shock_top", "shock_bot"], "stroke": 55}
}
```

Fixtures add the expected solver output: shock travel per step and every point's x/y per step.
Fork and wheel sizes are in `geometry` already; centre of mass, chainring/cog sizes and brake mount
get added in K3.

**Update (W0):** the bike JSON files in `src/lib/kinematics/bikes/` are now the source of truth for
bike definitions; the Python package will be changed to load them. Types and a build-time name
check are in `src/lib/kinematics/bike.ts`. Each file has three layers:

- Linkage: `points`, `groups`, `shock` (as above). The BB is at (0, 0) for every bike.
- `geometry`: facts from the manufacturer's chart (reach, stack, head angle, head tube length,
  actual seat angle, seat tube length, fork axle-to-crown/offset/travel, wheel bead diameters and
  tyre widths). Frame space is oriented as in the chart.
- `appearance`: drawing only. Extra cosmetic points (each carried by one rigid body: `frame` or a
  group), `outlines` per body (control points, see W0b), fallback `bodies` shapes for bikes
  without outlines, shock sizes, rider fit, rotor sizes. No drivetrain (dropped, see Decisions).

The drawing is built from parameters by `src/lib/kinematics/drawing.ts` (pure TS, no DOM) and
rendered by `src/components/suspension/BikeView.svelte`. Shapes can use the derived points `bb`,
`head_tube_top`, `head_tube_bottom`, `seat_tube_top` and `front_axle`. The frame is pitched so both
tyres touch the ground (matters for mixed wheels).

**Adding a bike:** the owner supplies the geometry chart and a side-on photo. Claude fills in
`geometry` from the chart. The owner traces the frame and links in the bike lab
(`npm run dev`, then http://localhost:4321/dev/bike-lab/), clicks the pivots (and seatpost-axis
markers), calibrates to mm (origin at the BB, scale from the chart chainstay) and exports JSON;
its `points`, `groups`, `shock` and `appearance.extra_points`/`outlines` go into the bike file.
Then `node scripts/smooth-outlines.ts <bike.json>` turns the traced outlines into clean ones.
Photos stay local and are never committed.

**Update (W0b):** `appearance.outlines` holds traced SVG paths per body (frame or group, mm, y up,
fill-rule evenodd). A body with an outline is drawn from it; `bodies` shapes remain as a fallback
for bikes without a tracing. The shock, fork, cockpit, seatpost and wheels stay
parametric: the fork and cockpit hang off the chart's head tube (reach, stack, head angle), the
seatpost off `rider.seatpost_axis` (two frame marker points).

## Key technical decisions (from design discussion, 2026-12-17)

- **Solver.** Newton-Raphson on member-distance constraints, stepping through travel with each step
  starting from the previous solution (continuation). Continuation is what keeps the solver on the
  physically correct branch rather than a mirror-image assembly. General for any linkage; no
  closed-form special cases.
  - Python has two equivalent solvers in `kinematics_solver.py`: `solve_kinematics` (points and
    angles as unknowns) and `solve_kinematics_distance` (free point positions only). They agree to
    ~1e-12 mm.
  - Benchmarks: the speed difference came from `np.linalg.solve` vs `lstsq`, not the formulation.
  - Port the **positions-only** version: smaller system, no trig, simplest to port.
  - Use a hand-written Gaussian elimination with partial pivoting (systems are ~10×10 to 30×30).
- **Fail gracefully, never throw at the UI.** The solver returns a status (ok / singular /
  not converged / flipped). Detect mirror flips by checking that the signed area of each 3-point
  group keeps its top-out sign. The UI shows invalid geometry (e.g. red links) instead of erroring.
- **Separate solver step size from output resolution.** Coarse steps while dragging or optimizing,
  fine steps when idle. The tangent from the converged Jacobian (implicit function theorem) gives
  exact d(position)/d(travel), used for leverage ratio and as the predictor for the next step.
- **Frame dragging drives by wheel travel, not shock length.** Swap the driven constraint (e.g. rear
  axle height relative to the frame). The rear end is one degree of freedom, so the "physics" is a
  single spring-damper along wheel travel. Leverage ratio converts shock spring rate into wheel rate.
  Front and rear travel differ, so the frame pitches; render in ground coordinates with both
  wheels on the ground.
- **Editing happens at top-out.** Member lengths are recomputed from the edited geometry.
- **Optimizer.** Differential evolution in a Web Worker, time-bounded, with a Stop button. It sends
  the best design so far each generation so the bike visibly changes shape. Design variables are
  pivot coordinates within bounds boxes drawn in the UI. Infeasible candidates (no assembly, toggle
  mid-stroke, flip) get a penalty score. Targets start as presets (linear, progressive X%,
  regressive); draggable target curves later. Play stays enabled during a run; Edit is disabled.
- **AS/AR need inputs beyond the linkage:** centre-of-mass height, wheel size, chainring and cog
  sizes, and which link carries the brake caliper. **The owner supplies definitions and values**
  (domain expertise); don't invent them.
- **Prototype new math in Python first** (it's easier to verify with matplotlib), then port to TS
  with fixtures.

## Running locally

```
npm install        # once, or after pulling new dependencies
npm run dev        # live-reloading preview at http://localhost:4321
npm run build      # production build into dist/ (what CI runs)
npm run format     # Prettier, 110 columns
```

## Milestones

Each milestone is sized for roughly one focused session. Tracks K (Python, in the kinematics
repo) and W (web, here) can run in parallel where dependencies allow.

### M0: Site skeleton and deploy

- Astro project with home page, resume page (link to or embed `BenHolmesResume.pdf`), projects
  index, and one placeholder write-up.
- GitHub Actions workflow deploying to Pages. The owner switches Pages source to Actions.
- Minimal, clean styling. No widget yet.
- **Done when:** the site is live at bengholmes.github.io and adding a write-up means adding one
  Markdown file.

### W0: Bike graphics at top-out (no dependencies)

- Bike JSON format with geometry and appearance layers; parametric SVG drawing of the frame, links,
  shock, fork, wheels, cockpit and saddle, themed for light and dark mode. (A drivetrain was drawn
  too, then dropped.)
- **Done when:** the kinematics write-up shows a nice static drawing of the Tyee at top-out.
- Later, separately: animate it (needs W1), add the other bikes, build the bike lab page.

### W0b: Bike lab v1 (depends on W0)

- Dev-only page at `/dev/bike-lab/` (`src/pages/dev/[tool].astro`, left out of production builds).
  Load a photo; trace each member with a smart brush that snaps to colour edges; outlines are traced
  from the paint and smoothed; click pivots per member (clicks near an existing point share it);
  calibrate to mm; export JSON. Undo, zoom/pan, autosave to the browser's IndexedDB.
- Code: `src/lib/lab/trace.ts` (smart brush, boundary tracing, smoothing; pure TS),
  `project.ts` (model and export), `store.ts` (IndexedDB), `src/components/lab/BikeLab.svelte`.
- Photos stay local and are never committed.
- **Done when:** the Tyee is traced from the Propain photo and drawn from the tracing on the site.

### W0c: Parts library (depends on W0; proposed 2026-12-17, not yet started)

- Hand-drawn SVG parts (shock with reservoir, saddle and dropper, cranks, derailleur, fork lowers),
  1 unit = 1 mm, with named anchor markers that the renderer fits to the bike's points. Parts that
  change length come in sliding pieces. The owner refines Claude's drafts in Inkscape.
- One part per session, reviewed on a dev-only parts gallery page.

### K1: Export fixtures from Python (kinematics repo)

- Script in `kinematics/scripts/` that writes each preset bike and its solver output to JSON in the
  format above.
- Copy the output into `src/lib/kinematics/fixtures/` here, and document the command.
- **Done when:** fixtures exist for all preset bikes.

### W1: TypeScript solver core (depends on K1)

- `lib/kinematics`: bike model, positions-only Newton-Raphson solver with continuation, Gaussian
  elimination, status reporting and the flip check.
- Vitest tests reproducing the K1 fixtures within ~1e-6 mm.
- **Done when:** the tests pass for all bikes.

### W2: Widget v1 (depends on M0, W1)

- Svelte island on the solver write-up page: bike dropdown, SVG linkage plot (same colour scheme
  as Python `plot_bike`), Play/Pause animation, leverage ratio curve.
- **Done when:** a visitor can pick each bike and watch it cycle, with the LR curve shown.

### K2: Drive by wheel travel and leverage ratio (kinematics repo)

- Generalise the driven constraint (shock length or rear axle travel).
- Compute wheel travel and leverage ratio (exact, via the tangent). Plot and sanity-check them.
- **Done when:** LR vs wheel travel curves for all bikes look plausible to the owner.

### K3: Fork, AS, AR (kinematics repo; needs owner input)

- Add fork and geometry parameters to the bike model (and the JSON format).
- AS/AR definitions and preset values from the owner. Implement and plot them.
- **Done when:** the owner signs off on the AS/AR curves for the presets.

### W3: Frame drag and physics (depends on W2, K2, K3 fork)

- Drag the frame to compress the front and rear; spring-damper return to sag; frame pitch.
- Port the K2 math with fixtures.

### W4: AS/AR curves in the widget (depends on K3)

### W5: Edit mode (depends on W2)

- Drag pivots at top-out, re-solve live, show invalid geometry, reset button.

### W6: Optimizer (depends on W4, W5)

- Differential evolution in a Web Worker; target presets; bounds boxes; time limit; Stop; live
  best-so-far.

### W7: Write-up content

- The owner writes the solver write-up; the widget is embedded in it. Can start any time after W2.

## Status

- [x] M0 Site skeleton and deploy (live 2026-12-17)
- [x] W0 Bike graphics at top-out (Tyee only, 2026-12-17).
- [x] W0b Bike lab v1 (2026-12-17). Tyee traced by the owner, smoothed, and drawn from that.
  Committed and pushed on `bike-sim` (6b16e08).
- [ ] W0c Parts library
- [ ] K1 Export fixtures
- [ ] W1 TS solver core. Ported early (2026-12-17, `src/lib/kinematics/solver.ts`) for the frame drag;
  matches Python's `solve_kinematics_distance` on the Tyee JSON to every printed digit at bottom-out
  (one-off check, scratch script). Still to do: K1 fixtures and Vitest tests.
- [ ] W2 Widget v1
- [ ] K2 Wheel travel and LR
- [ ] K3 Fork, AS, AR
- [ ] W3 Frame drag and physics. A first version is live on the page (2026-12-17, owner's request):
  drag the frame and the shock and fork compress to bottom-out, spring back on release. Placeholder
  physics (see Decisions); still to do: real spring rates, sag, wheel travel from K2.
- [ ] W4 AS/AR curves
- [ ] W5 Edit mode
- [ ] W6 Optimizer
- [ ] W7 Write-up

## Next up: fixtures and real physics (K1, then W1 tests, then K2/K3 for W3)

**Update (2026-12-17, later):** the model moves. The Tyee on the kinematics page can be dragged;
see the W1/W3 status lines. What it doesn't have yet: K1 fixtures and tests, a rider mass and CoM
(so no sag), and wheel travel/LR from Python (K2). The notes below are from before that session.


Notes for the next session, as of 2026-12-17:

- **The bike JSON here is the source of truth** (`src/lib/kinematics/bikes/propain_tyee.json`). The
  Python `kinematics/src/kinematics/bike.py` still defines the Tyee in code with the **old** points
  and names (`low_rock_arm`, `low_rock_frame`, `high_rock_arm`). K1 should make Python load the
  JSON for the Tyee (rather than copy numbers), then export fixtures from it. The Specialized Enduro
  and Santa Cruz Hightower exist only in Python so far; they have no JSON or drawing yet.
- Current Tyee linkage: pivots `horst_pivot`, `shock_bot`, `main_pivot` (fixed),
  `high_rock_frame` (fixed), `seatstay_pivot`, `shock_top`, `rear_axle`; groups
  `rear_triangle` [horst_pivot, seatstay_pivot, rear_axle], `high_rocker` [high_rock_frame,
  seatstay_pivot, shock_top], `low_rocker` [horst_pivot, shock_bot, main_pivot]; shock
  [shock_bot, shock_top], eye-to-eye ~204 mm, stroke 55 (unconfirmed, see below).
- The kinematics repo had **uncommitted changes** at the end of this session (`pyproject.toml`,
  `kinematics_solver.py`, `plotting.py`, plus untracked `benchmarks/`, `scripts/animate_tyee.py`,
  `src/kinematics/example.py`). Ask the owner before touching or committing them.
- `drawing.ts` draws from top-out positions. To animate, pass solved point positions and move each
  outline and extra point with its body (a rigid transform from the body's top-out pivots to its
  solved pivots). `groundGeometry()` and the pitch code show how the bike is levelled.
- The owner cares about the physics and the optimizer; keep drawing work minimal.

## Open questions

- Custom domain later? (`bengholmes.com` used to be configured; the CNAME was removed.) For now,
  github.io.
- uPlot vs Chart.js (decide at W2).
- AS/AR definitions and preset parameters (owner, at K3).
- Tyee geometry is the 2023 Tyee 170 size L **29er** chart (mtb-news geometrics); no reliable
  mixed-wheel chart was found online (Propain's site blocks automated fetches). Mixed wheels are
  modelled by fitting a 27.5" rear wheel and pitching the frame. Owner to confirm or supply the
  official mixed chart. Check: the derived wheelbase (1264 mm) matches the chart exactly.
- **Tyee re-traced in the bike lab (2026-12-17).** Rear axle now (-443.1, 40.8): 17 mm above the
  29er chart's BB drop (23.8 mm), up from 9 mm before. Owner's calibration rotation unknown; the
  traced head tube front edge sits ~31 mm ahead of the chart's head tube axis at y = 580 and 600 mm
  (about the tube radius), so the rotation looks right. The chart stack is ~18 mm above the top of
  the traced (pink) head tube, presumably the headset cup. Python `bike.py` uses the old names.
- **Tyee re-measured from a photo (2026-12-17, superseded by the lab trace above).** The old points (from another agent and
  an online tool) were rough; the owner asked for the photo to be used instead. All linkage points
  and the frame shape points in `propain_tyee.json` now come from Propain's Tyee 6 AL frameset
  studio photo (size unknown, probably L: its head tube lands within ~15 mm of the L chart's).
  - Method: bolt centres picked on zoomed, gridded crops. BB at origin; scale from the chart
    chainstay (445 mm, 1.082 px/mm); rotated so the photo's head tube front edge (65.05°) matches
    the chart head angle (64.1°). Accuracy a few mm; the head tube edge angle is good to ~1°.
  - Result: rear axle moved from (-445, 15.1) to (-443.8, 32.8); other pivots moved 5–16 mm,
    mostly from the rotation. Shock eye-to-eye is now 204 mm (a 205 mm metric shock).
  - Resolved: stroke 55 mm confirmed (210 x 55 shock, see the travel note below).
  - Was open: shock **stroke** is still 55 mm. Standard 205 mm shocks are 57.5–65 mm stroke; the photo
    can't show it. Owner to confirm.
  - Open: in chart orientation the rear axle is 32.8 mm above the BB, but the chart's (29er) BB
    drop is 23.8 mm. A ~1° error in the head tube edge, or the photo frame being set up for
    mixed wheels, would explain it.
  - The Python `bike.py` Tyee is now out of date; it should load the JSON (see Decisions).
  - Overlay scripts (one-off, matplotlib) are in the session scratchpad; move them to the
    kinematics repo if they're worth keeping.
- Placeholders to confirm: 2.5" tyres, 200 mm rotors, seatpost exposure. Chainring and cog sizes
  (no longer in the bike file) come back as `geometry` inputs at K3 when AS needs them.
- **Tyee size or scale (2026-12-17).** Traced head tube in (owner's clicks, axis snapped to the
  front edge at 66.6° in the photo). Levelled (586 fork, 29/27.5): HA 63.0°, reach 447, stack 635,
  wheelbase 1248, BB height 343. Checks against the mtb-news chart: HA matches what L would give
  (64.1 − ~0.9 mixed − ~0.2 fork); the BB/rear-axle/head-tube triangle matches L to 0.3° (the
  photo is simply ~2° tilted); head tube length 113 (L 115, M 105) and seat collar ~443 from the
  BB (L 450, M 425) say L. But the head tube is ~2% too close to the BB (777 vs L 792, M 770), so
  reach and wheelbase come out ~16 mm short of L. Either the scale (from the BB–rear axle clicks,
  445 mm) is ~2% off, or the frame isn't L. A longer scale reference would settle it.
- **Tyee travel (web search, 2026-12-17).** 2023 Tyee: 160 mm rear, **210 x 55 mm** shock, 160 or
  170 mm fork (Vital MTB, Propain, Pinkbike). The file keeps stroke 55 and fork travel 170 (the chart
  is the 170 mm build). Checks against the trace: the solved rear axle rises 156 mm in frame y over
  the full stroke (vs 160), with dy/ds 3.12 at top-out to 2.34 at bottom-out (Pinkbike: 3.17 to
  2.48, average 2.9). But the traced shock eye-to-eye is **204 mm vs 210**: ~3% short, the same
  direction as the "head tube ~2% too close to the BB" finding above. Strong hint that the trace's
  scale is ~2–3% small. Owner to decide whether to rescale (the 210 mm eye-to-eye is a good, long
  scale reference). Not changed yet.
- Spring rates, rider mass and CoM for the drag physics (owner, at W3/K3).
- Where should the bike JSON live long-term so Python can load it (this repo, the kinematics repo,
  or a copy in each)? Currently this repo.

## Decisions log

Append one line per decision: date, decision, reason.

- 2026-12-17: Astro + Svelte + TypeScript, GitHub Pages via Actions. Static site, owner is not a
  front-end developer, and the widget is an island.
- 2026-12-17: Widget code lives in this repo; Python stays in `kinematics` as the reference, linked
  by JSON fixtures. Keeps all web tooling in one place.
- 2026-12-17: Port the positions-only solver to TS.
- 2026-12-17: Briefly used plain HTML, then switched to Astro as planned. Node.js LTS installed
  via winget. Photo lives in `src/assets/` so Astro resizes it at build time.
- 2026-12-17: Resume page combines the hardware, software and telescope resumes into one list; the
  PDF download (`public/resume/Ben_Holmes_Resume.pdf`) is the hardware resume. Old root
  `BenHolmesResume.pdf` deleted. Phone number left off the HTML page (it's in the PDF).
- 2026-12-17: Top bar (Home / Projects / Resume) and light/dark toggle live in `Base.astro`. Theme
  defaults to the visitor's system setting; a manual choice is saved in localStorage. Colours are
  CSS variables in `global.css`, overridden under `[data-theme="dark"]`.
- 2026-12-17: Projects are an Astro content collection: one Markdown file per project in
  `src/content/projects/`, frontmatter schema in `src/content.config.ts` (title, dates, sortDate,
  summary, status, tags, optional repo). `/projects/` lists them as cards, newest first;
  `src/pages/projects/[id].astro` renders each write-up. The kinematics page has no repo link
  because the repo is private. It will need to become `.mdx` at W2 to embed the widget.
- 2026-12-17: Deploy workflow uses withastro/action@v6 (Node 24). v3 defaulted to Node 20, which
  Astro 7 rejects. Pages source switched to GitHub Actions via `gh api`. Site is live.
- 2026-12-17: Bike graphics are parametric (drawn from chart geometry and a few appearance
  numbers), not hand-drawn or traced art. Adding a bike means filling in data, which AI can do
  from a geometry chart and photo; parts attach to rigid bodies so they will animate for free.
- 2026-12-17: Bike JSON files become the source of truth; Python will load them later.
- 2026-12-17: BB at (0, 0) for every bike.
- 2026-12-17: Added the Svelte and MDX integrations. `kinematics.md` is now `.mdx` and embeds
  `<BikeView>`. BikeView renders at build time with no client JS until animation is added.
  Added `prettier-plugin-svelte`.
- 2026-12-17: Bike colours are `--bike-*` CSS variables in `global.css`, with dark overrides.
- 2026-12-17: Frame `tube` shapes have flat ends (round ends bulged at joints), with a round boss
  added automatically at any end that is a linkage pivot. Fork stanchions and lowers sit on the
  steering axis, with the offset in the dropout.
- 2026-12-17: Tyee points re-measured from the Propain photo (owner: "go off the photo"). Seat
  tube is kinked, so the dropper now follows `appearance.rider.seatpost_axis` (two points on the
  upper seat tube) with `seatpost_exposed` (110 mm, dropped for looks) instead of a saddle height
  along the chart seat angle.
- 2026-12-17: Bike lab redesigned from "drag points over a photo" to tracing (owner's request):
  smart brush (flood fill inside the brush, by colour similarity to colours under the stroke
  centre), mask boundary traced, Gaussian-smoothed and written as Catmull-Rom Béziers.
- 2026-12-17: Frame and links are now drawn from traced outlines (`appearance.outlines`), replacing
  the parametric tube shapes for the Tyee. The shock stays parametric (owner: it'll get a better
  model), so the lab doesn't need a shock outline.
- 2026-12-17: Lab points can be pivots or markers (cosmetic, exported to `extra_points`). The lab's
  calibration origin (the BB) is never exported as a point.
- 2026-12-17: Tyee points now come from the owner's lab trace, with new names: `horst_pivot` (was
  `low_rock_arm`), `main_pivot` (was `low_rock_frame`), `seatstay_pivot` (was `high_rock_arm`).
  Groups renamed from the lab's link_1..3 to rear_triangle, high_rocker, low_rocker. Derailleur
  moved with the rear axle. Seatpost axis fitted to the traced seat tube's rear edge (75.3°).
- 2026-12-17: Fork axle-to-crown 586 mm (owner, from Propain).
- 2026-12-17: The fork hangs off the traced head tube (owner: orientation of the photo shouldn't
  matter once levelled). Optional `geometry.head_tube` {top, bottom} from lab markers named
  `head_tube_top`/`head_tube_bottom` overrides reach/stack/head angle for placing the fork; those
  chart numbers become a check, via `groundGeometry()` in drawing.ts (levelled head angle, reach,
  stack, BB height, wheelbase...). Reason: mixing traced rear-end points with a chart-placed head
  tube put the two ~2° apart (levelled HA 62.4°, reach 456 mm with the chart head tube).
- 2026-12-17: Lab "Snap to edges" for the head tube: scan lines across the clicked axis find the
  tube's outermost strong colour change each side, straight lines are fitted (outliers dropped,
  non-straight edges ignored) and the axis takes their direction. ±4 px click errors give ±0.3°
  instead of ±3°. `prepareImage` now weights colour by alpha (this photo's transparent pixels hold
  grey/white junk that looked like edges).
- 2026-12-17: Drivetrain dropped from the drawing and the bike format (cassette, chain, derailleur,
  cranks, chainring). Owner: the site is for showing the physics and optimizer, so it just has to
  work; looks are secondary. The drawing is now frame, links, shock, fork, cockpit, seatpost,
  wheels and both rotors.
- 2026-12-17: Outlines can be control points (closed loops of [x, y]) drawn as a centripetal
  Catmull-Rom spline (`smoothLoopsPath` in drawing.ts), as well as raw SVG paths.
  `scripts/smooth-outlines.ts` makes them from a tracing: rasterise at 0.5 mm with a boss disc
  around each pivot (13 mm frame/rear triangle, 11 mm rockers), trace, Gaussian-smooth (10 / 3 mm),
  keep points to 2.5 / 1 mm tolerance, and check every pivot is ≥ 6 mm inside the drawn curve.
  Owner: the traced Tyee was wavy; it only needs to look roughly like a Tyee and match the pivots.
- 2026-12-17: A frame drawn from an outline gets an exact head tube (56 mm, `HEAD_TUBE_WIDTH`)
  on the steering axis with square ends, and smooth-outlines.ts trims the frame flush with its
  faces, so the fork crown and stem sit squarely on it.
- 2026-12-17: Frame drag built ahead of K1/W1 (owner asked to get the bike moving). Solver ported
  from Python's positions-only solver as-is (`solver.ts`): solves the full stroke once at 0.25 mm
  shock steps (~7 ms) and interpolates. Never throws; returns ok / singular / not converged /
  flipped (signed area of each 3-point group).
- 2026-12-17: Drag physics (`suspension.ts`) is a placeholder toy, not W3: two coordinates (shock
  and fork travel, as fractions of stroke/travel), equal linear springs per fraction (1.2 Hz, 50%
  damping), no rider mass (rests at top-out, no sag), hard stops at both ends. The grabbed frame
  point is pulled to the pointer by a stiff spring, so where you grab sets the front/rear split.
  Both tyres stay on flat ground; the fork compresses along the steering axis.
- 2026-12-17: `drawBike(bike, pose?)` draws a solved pose: linkage outlines get a rigid transform
  from their first two top-out points to the solved ones; shock, wheels and fork lowers are rebuilt
  each frame; the shock can keeps its top-out length. The ground is at y = 0 in ground space and the
  view box is fixed at top-out. `BikeView` is now hydrated (`client:load`).
- 2026-12-17: Riding on page load (owner): smooth value-noise ground, 0-20 mm (`terrain.ts`), scrolls
  right to left at 2 m/s. The frame stays where the drag puts it (owner: no rocking); each wheel follows
  the ground kinematically (the shock/fork travel that lifts that axle onto the ground under it, frame
  held still, tyre seen as a circle). Pause/Ride button; starts paused for reduced-motion visitors;
  animates only while on screen. A full rigid-body version (pick-up and drop, bigger rocks, frame
  pitching) was tried and dropped at the owner's request.
