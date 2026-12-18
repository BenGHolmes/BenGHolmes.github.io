<!--
  Side view of a bike, drawn from its JSON definition. Rendered to plain SVG at build time (top-out),
  then, in the browser, bumpy ground scrolls under it so the wheels move, and the frame can be grabbed
  and dragged up and down: the shock and fork compress until they bottom out and spring back on
  release (see lib/kinematics/suspension.ts). Colours come from the --bike-* variables in global.css,
  so the drawing follows the light/dark theme.

  Front-end notes: `$state` values re-render the SVG when they change. The animation runs on
  requestAnimationFrame (once per screen refresh) only while something moves and the drawing is on
  screen. Visitors whose system asks for reduced motion start with the ride paused.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { checkBike, type BikeDefinition } from "../../lib/kinematics/bike";
  import { drawBike, type Pose } from "../../lib/kinematics/drawing";
  import { SuspensionSim } from "../../lib/kinematics/suspension";

  let { bike }: { bike: BikeDefinition } = $props();

  let sim: SuspensionSim | null = null;
  let pose = $state<Pose | undefined>(undefined);
  let readout = $state({ shock: 0, fork: 0, stroke: 0, forkTravel: 0 });
  let ready = $state(false);
  let riding = $state(false);
  let groundPath = $state("");
  let solveError = $state("");
  const drawing = $derived(drawBike(checkBike(bike), pose));

  let frameGroup: SVGGElement;
  let groundGroup: SVGGElement;
  let figure: HTMLElement;
  let frameId = 0;
  let lastTime = 0;
  let onScreen = true;

  onMount(() => {
    sim = new SuspensionSim(bike);
    if (sim.table.status !== "ok") solveError = `The linkage solve stopped early (${sim.table.status}).`;
    readout = { shock: 0, fork: 0, stroke: sim.stroke, forkTravel: sim.forkTravel };
    riding = sim.riding = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    ready = true;
    render();
    wake();
    // Only animate while the drawing is on screen.
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      wake();
    });
    observer.observe(figure);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frameId);
    };
  });

  function wake() {
    if (!frameId && onScreen) frameId = requestAnimationFrame(tick);
  }

  function toggleRide() {
    if (!sim) return;
    riding = sim.riding = !sim.riding;
    wake();
  }

  /** The ground profile across the view, filled down to the bottom of the view box. */
  function ground(): string {
    if (!sim) return "";
    const [x0, x1] = drawing.viewX;
    const bottom = -15;
    let d = `M${x0.toFixed(0)} ${bottom}`;
    for (let x = x0; x < x1 + 10; x += 10)
      d += `L${x.toFixed(0)} ${sim.terrain.height(x + sim.offset).toFixed(1)}`;
    return d + `L${(x1 + 10).toFixed(0)} ${bottom}Z`;
  }

  function render() {
    if (!sim) return;
    pose = { points: sim.points(), forkTravel: sim.forkCompression, placement: sim.placement };
    readout = { ...readout, shock: sim.shockTravel, fork: sim.forkCompression };
    groundPath = ground();
  }

  /** Pointer position mapped through an SVG group's transform (to frame or ground space, y up). */
  function toLocal(group: SVGGElement, e: PointerEvent) {
    const m = group.getScreenCTM()!.inverse();
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
  }

  function tick(time: number) {
    frameId = 0;
    if (!sim) return;
    sim.step(lastTime ? (time - lastTime) / 1000 : 0);
    lastTime = time;
    render();
    if (sim.atRest || !onScreen) {
      lastTime = 0;
      return;
    }
    frameId = requestAnimationFrame(tick);
  }

  function onPointerDown(e: PointerEvent) {
    if (!sim || !(e.target as Element).closest("[data-grab]")) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const p = toLocal(frameGroup, e);
    sim.startDrag({ x: p.x, y: p.y }, toLocal(groundGroup, e).y);
    wake();
  }

  function onPointerMove(e: PointerEvent) {
    if (sim?.dragging) sim.moveDrag(toLocal(groundGroup, e).y);
  }

  function onPointerUp() {
    sim?.endDrag();
  }

  const fmt = (v: number) => v.toFixed(0);
</script>

<figure class="bike-view" class:ready bind:this={figure}>
  <svg
    viewBox={drawing.viewBox}
    role="img"
    aria-label={bike.title}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
  >
    <g transform="scale(1,-1)" bind:this={groundGroup}>
      {#if groundPath}
        <path class="terrain" d={groundPath} />
      {:else}
        <path class="ground" d={drawing.ground} />
      {/if}
    </g>
    <g transform={drawing.transform} bind:this={frameGroup}>
      {#each drawing.parts as part}
        <path class={part.cls} d={part.d} transform={part.transform} data-grab={part.grab ? "" : undefined} />
      {/each}
    </g>
  </svg>
  <figcaption>
    {#if solveError}
      {solveError}
    {:else if ready}
      <span>
        Grab the frame and push it down. Shock {fmt(readout.shock)} / {fmt(readout.stroke)} mm, fork
        {fmt(readout.fork)} / {fmt(readout.forkTravel)} mm.
      </span>
      <button type="button" onclick={toggleRide}>{riding ? "Pause ride" : "Ride"}</button>
    {:else}
      {bike.title}, at top-out.
    {/if}
  </figcaption>
</figure>

<style>
  .bike-view {
    margin: 1.5rem 0;
  }

  svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
    user-select: none;
  }

  .ready [data-grab] {
    cursor: grab;
    touch-action: none; /* so a touch drag on the frame moves the bike instead of scrolling */
  }

  .ready svg:active [data-grab] {
    cursor: grabbing;
  }

  figcaption {
    margin-top: 0.4rem;
    font-size: 0.85rem;
    color: var(--muted);
    text-align: center;
    font-variant-numeric: tabular-nums;
  }

  button {
    margin-left: 0.5rem;
    font: inherit;
    color: inherit;
    background: none;
    border: 1px solid var(--bike-line-soft);
    border-radius: 999px;
    padding: 0.05rem 0.7rem;
    cursor: pointer;
  }

  button:hover {
    border-color: var(--bike-line);
  }

  path {
    stroke-linejoin: round;
    stroke-linecap: round;
    fill-rule: evenodd; /* so holes in traced outlines (the front triangle) show */
  }

  .ground {
    fill: none;
    stroke: var(--bike-line-soft);
    stroke-width: 3;
  }

  .terrain {
    fill: var(--bike-line-soft);
    stroke: var(--bike-line-soft);
    stroke-width: 3;
  }

  .tyre {
    fill: none;
    stroke: var(--bike-tyre);
    stroke-width: 60;
  }

  .rim,
  .rotor {
    fill: none;
    stroke: var(--bike-line-soft);
    stroke-width: 2.5;
  }

  /* Bodies: a wide outline stroke under an unstroked fill gives one silhouette per body. */
  .outline {
    stroke-width: 5;
  }

  .fill {
    stroke: none;
  }

  .frame.outline,
  .part.outline,
  .fork.outline {
    fill: var(--bike-line);
    stroke: var(--bike-line);
  }

  .frame.fill {
    fill: var(--bike-frame);
  }

  .part.fill,
  .fork.fill {
    fill: var(--bike-part);
  }

  .link.outline {
    fill: var(--bike-accent);
    stroke: var(--bike-accent);
  }

  .link.fill {
    fill: var(--bike-link);
  }

  .shock.outline {
    fill: var(--bike-shock-line);
    stroke: var(--bike-shock-line);
  }

  .shock.fill {
    fill: var(--bike-shock);
  }

  .pivot {
    fill: var(--bike-link);
    stroke: var(--bike-accent);
    stroke-width: 2.5;
  }

  .pivot.fixed {
    fill: var(--bike-accent);
  }
</style>
