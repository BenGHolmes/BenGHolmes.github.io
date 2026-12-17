---
title: Suspension kinematics
dates: 2026 – present
sortDate: 2026-12-17
summary: A general solver for mountain bike rear suspension linkages. Pick a bike, compress the suspension and see how the geometry moves. An interactive version is coming to this page.
status: in progress
tags: [Python, TypeScript, numerical methods]
---

Full-suspension mountain bikes use linkages to control how the rear wheel moves as the suspension
compresses. Small changes to pivot locations change how the bike pedals, brakes and feels at
different points in its travel.

At Specialized I wrote a generic suspension kinematics solver in MATLAB. It replaced per-bike
solvers and cut simulation time from over 20 seconds to under 1. This project is a fresh version
of that idea, built to run in the browser.

## How it works

A bike is described as a set of pivot points, rigid groups of points (the front triangle, rear
triangle and links), and a shock. The solver compresses the shock in small steps through its
stroke. At each step it uses Newton-Raphson to find the pivot positions that keep every rigid
member at its original length, starting from the previous step's solution. Starting from the
previous step keeps the solver on the physically correct solution, rather than a mirror-image
assembly of the same linkage.

The solver is general: any linkage layout works, with no special-case geometry per bike. Presets
so far include the Specialized Enduro, Propain Tyee and Santa Cruz Hightower.

## Coming next

- An interactive widget on this page: pick a bike, watch it cycle through its travel, and drag the
  frame to compress it.
- Curves of leverage ratio, anti-squat and anti-rise through the travel.
- An editor for dragging pivots around, and an optimizer that moves them to match a target curve.
