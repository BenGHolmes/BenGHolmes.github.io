# CLAUDE.md

Personal website for Ben Holmes (bengholmes.github.io), including an interactive bike suspension
kinematics widget.

## Start here

1. Read `PLAN.md`. It has the architecture, decisions, milestones and status.
2. Work on **one milestone per session**, the one the user names, or the next unchecked milestone
   whose dependencies are done. Confirm the milestone with the user before starting.
3. At the end of the session, update `PLAN.md`: tick the status box, record new decisions in the
   Decisions log, and add any open questions.

## Context

- The owner is a mechanical engineer and a capable Python developer, **not a front-end developer**.
  Prefer simple, conventional setups and explain front-end concepts briefly when they come up.
- The math is the owner's domain. Don't invent vehicle-dynamics definitions or parameters (anti-squat,
  anti-rise, centre of mass, etc.); ask.
- The Python reference implementation lives in `C:\Users\7benh\Documents\kinematics` (repo
  `BenGHolmes/kinematics`). The TypeScript port must match it, verified by JSON fixtures exported
  from that repo. If the math needs to change, change it in Python first.
- Formatting and lint conventions in the Python repo: black and pylint, line length 110.
  For TypeScript here, use Prettier with a 110 print width to match.

## Conventions

- Ask before committing or pushing; the commit workflow for this repo hasn't been settled yet.
- Bike widget work lives on the `bike-sim` branch. `master` auto-deploys to the live site, so don't
  merge or push to it without asking.
- The git history is ~480 MB of old assets. Don't rewrite history without asking.

## Environment notes (Windows)

- `node`/`npm` aren't on Git Bash's PATH. In bash, prefix `PATH="$PATH:/c/Program Files/nodejs"`;
  in PowerShell, refresh it first:
  `$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")`.
  Node 26 runs `.ts` files directly (e.g. `node scripts/smooth-outlines.ts ...`).
- The owner usually has `npm run dev` running on port 4321 already; check before starting another.
- Visual checks: headless Edge can screenshot a page, e.g.
  `msedge --headless=new --window-size=900,700 --screenshot=<file.png> http://localhost:4321/projects/kinematics/`
  (`msedge` is in `C:\Program Files (x86)\Microsoft\Edge\Application`).
- `PLAN.md` uses CRLF line endings; scripted edits must keep them.
- The bike lab is at http://localhost:4321/dev/bike-lab/ (dev server only; never built).
