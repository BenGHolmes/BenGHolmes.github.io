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
  "points": [{"name": "rear_axle", "x": -445, "y": 15.1, "fixed": false}],
  "groups": [{"name": "rear_triangle", "points": ["rear_axle", "low_rock_arm", "high_rock_arm"]}],
  "shock": {"name": "shock", "points": ["shock_top", "shock_bot"], "stroke": 55}
}
```

Fixtures add the expected solver output: shock travel per step and every point's x/y per step.
Fields for the fork, wheel size, centre of mass, drivetrain and brake mount get added in K3.

**Update (W0):** the bike JSON files in `src/lib/kinematics/bikes/` are now the source of truth for
bike definitions; the Python package will be changed to load them. Types and a build-time name
check are in `src/lib/kinematics/bike.ts`. Each file has three layers:

- Linkage: `points`, `groups`, `shock` (as above). The BB is at (0, 0) for every bike.
- `geometry`: facts from the manufacturer's chart (reach, stack, head angle, head tube length,
  actual seat angle, seat tube length, fork axle-to-crown/offset/travel, wheel bead diameters and
  tyre widths). Frame space is oriented as in the chart.
- `appearance`: drawing only. Extra cosmetic points (each carried by one rigid body: `frame` or a
  group), shapes per body (`tube` between two points or rounded `plate` around several; a group
  left out is drawn as a plate around its points), shock, drivetrain, rider fit, rotor sizes.

The drawing is built from parameters by `src/lib/kinematics/drawing.ts` (pure TS, no DOM) and
rendered by `src/components/suspension/BikeView.svelte`. Shapes can use the derived points `bb`,
`head_tube_top`, `head_tube_bottom`, `seat_tube_top` and `front_axle`. The frame is pitched so both
tyres touch the ground (matters for mixed wheels).

**Adding a bike (planned workflow):** the owner supplies the geometry chart and a side-on photo.
Claude fills in `geometry` from the chart and estimates pivots from the photo. A dev-only "bike
lab" page (not built yet) overlays the drawing on the photo so pivots can be dragged into place
and exported. Photos stay local and are never committed.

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
  shock, fork, wheels, cockpit, saddle and drivetrain (chain wrapped around ring, cog and
  derailleur pulleys), themed for light and dark mode.
- **Done when:** the kinematics write-up shows a nice static drawing of the Tyee at top-out.
- Later, separately: animate it (needs W1), add the other bikes, build the bike lab page.

### W0b: Bike lab v1 (depends on W0)

- Dev-only page (not linked from the site, not deployed): load a bike JSON and a local side-on
  photo, align the photo by clicking the BB and rear axle, then drag linkage points and frame
  shape points over it, with the drawing updating live. Export the edited JSON.
- Photos stay local and are never committed.
- The drag code is reused for W5 Edit mode.
- **Done when:** the Tyee's points and frame shapes can be corrected against the Propain photo and
  saved back to `propain_tyee.json`.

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
- [x] W0 Bike graphics at top-out (Tyee only, 2026-12-17; not yet committed). Joint and fork
  fixes done; Tyee linkage checked against a photo (see Open questions).
- [ ] W0b Bike lab v1
- [ ] W0c Parts library
- [ ] K1 Export fixtures
- [ ] W1 TS solver core
- [ ] W2 Widget v1
- [ ] K2 Wheel travel and LR
- [ ] K3 Fork, AS, AR
- [ ] W3 Frame drag and physics
- [ ] W4 AS/AR curves
- [ ] W5 Edit mode
- [ ] W6 Optimizer
- [ ] W7 Write-up

## Open questions

- Custom domain later? (`bengholmes.com` used to be configured; the CNAME was removed.) For now,
  github.io.
- uPlot vs Chart.js (decide at W2).
- AS/AR definitions and preset parameters (owner, at K3).
- Tyee geometry is the 2023 Tyee 170 size L **29er** chart (mtb-news geometrics); no reliable
  mixed-wheel chart was found online (Propain's site blocks automated fetches). Mixed wheels are
  modelled by fitting a 27.5" rear wheel and pitching the frame. Owner to confirm or supply the
  official mixed chart. Check: the derived wheelbase (1264 mm) matches the chart exactly.
- **Tyee re-measured from a photo (2026-12-17, resolved).** The old points (from another agent and
  an online tool) were rough; the owner asked for the photo to be used instead. All linkage points
  and the frame shape points in `propain_tyee.json` now come from Propain's Tyee 6 AL frameset
  studio photo (size unknown, probably L: its head tube lands within ~15 mm of the L chart's).
  - Method: bolt centres picked on zoomed, gridded crops. BB at origin; scale from the chart
    chainstay (445 mm, 1.082 px/mm); rotated so the photo's head tube front edge (65.05°) matches
    the chart head angle (64.1°). Accuracy a few mm; the head tube edge angle is good to ~1°.
  - Result: rear axle moved from (-445, 15.1) to (-443.8, 32.8); other pivots moved 5–16 mm,
    mostly from the rotation. Shock eye-to-eye is now 204 mm (a 205 mm metric shock).
  - Open: shock **stroke** is still 55 mm. Standard 205 mm shocks are 57.5–65 mm stroke; the photo
    can't show it. Owner to confirm.
  - Open: in chart orientation the rear axle is 32.8 mm above the BB, but the chart's (29er) BB
    drop is 23.8 mm. A ~1° error in the head tube edge, or the photo frame being set up for
    mixed wheels, would explain it.
  - The Python `bike.py` Tyee is now out of date; it should load the JSON (see Decisions).
  - Overlay scripts (one-off, matplotlib) are in the session scratchpad; move them to the
    kinematics repo if they're worth keeping.
- Placeholders to confirm: 32T chainring, 10–52 cassette drawn on the 24T cog, 2.5" tyres,
  170 mm cranks, 760 mm saddle height, 200 mm rotors, derailleur pulley positions. Chainring and cog
  sizes move into `geometry` at K3 when AS needs them.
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
