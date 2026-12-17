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
- Deploy: GitHub Actions builds Astro and publishes to Pages. **Requires the owner to switch the
  repo's Pages source to "GitHub Actions"** in Settings → Pages (currently serves the `master`
  branch root).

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

- [ ] M0 Site skeleton and deploy (Astro site builds locally with home, projects placeholder and
  resume pages; deploy workflow written. Remaining: push, and switch Pages source to Actions.)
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
