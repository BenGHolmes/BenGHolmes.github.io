<!--
  Side view of a bike, drawn from its JSON definition. Rendered to plain SVG at build time;
  no JavaScript runs in the browser yet. Colours come from the --bike-* variables in global.css,
  so the drawing follows the light/dark theme.
-->
<script lang="ts">
  import { checkBike, type BikeDefinition } from "../../lib/kinematics/bike";
  import { drawBike } from "../../lib/kinematics/drawing";

  let { bike }: { bike: BikeDefinition } = $props();
  const drawing = $derived(drawBike(checkBike(bike)));
</script>

<figure class="bike-view">
  <svg viewBox={drawing.viewBox} role="img" aria-label={bike.title}>
    <g transform={drawing.transform}>
      {#each drawing.parts as part}
        <path class={part.cls} d={part.d} />
      {/each}
    </g>
  </svg>
  <figcaption>{bike.title}, at top-out.</figcaption>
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
  }

  figcaption {
    margin-top: 0.4rem;
    font-size: 0.85rem;
    color: var(--muted);
    text-align: center;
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

  .tyre {
    fill: none;
    stroke: var(--bike-tyre);
    stroke-width: 60;
  }

  .rim,
  .rotor,
  .cassette {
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
  .crank.outline,
  .derailleur.outline,
  .fork.outline {
    fill: var(--bike-line);
    stroke: var(--bike-line);
  }

  .frame.fill {
    fill: var(--bike-frame);
  }

  .part.fill,
  .crank.fill,
  .derailleur.fill,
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

  .chain {
    fill: none;
    stroke: var(--bike-chain);
    stroke-width: 7;
  }

  .chain-links {
    fill: none;
    stroke: var(--bike-part);
    stroke-width: 2.5;
    stroke-dasharray: 6.35 6.35;
  }

  .chainring-teeth,
  .pulley {
    fill: none;
    stroke: var(--bike-chain);
    stroke-width: 2.5;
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
