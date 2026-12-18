<!--
  Bike lab: trace a bike's members on a side-on photo, then click its pivot points.

  How it's put together (front-end notes for the owner):
  - The photo and the paint are two <canvas> elements, one pixel per photo pixel. The smooth
    outlines and the points are an <svg> laid over them in the same pixel coordinates.
  - Zoom and pan move all three together with one CSS transform on the "stage" element.
  - Each member's paint is a mask (one byte per photo pixel), kept outside Svelte's reactivity
    because it's big. After each stroke the mask is traced into a smooth outline (trace.ts).
  - Work autosaves to the browser's IndexedDB (store.ts), so a refresh keeps it.
-->
<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import * as T from "../../lib/lab/trace";
  import {
    buildExport,
    emptyCalibration,
    pxToMm,
    type Calibration,
    type LabPoint,
    type Member,
    type MemberKind,
  } from "../../lib/lab/project";
  import { clearProject, loadProject, saveProject, type SavedProject } from "../../lib/lab/store";

  type Tool = "smart" | "brush" | "erase" | "point";

  /** Photos bigger than this (longest side, px) are scaled down on load to keep the masks small. */
  const MAX_SIDE = 2400;
  /** Clicking within this many screen px of a point picks that point instead of making a new one. */
  const SNAP_PX = 14;
  const COLORS = ["#e4572e", "#2e86de", "#17a398", "#f2a541", "#8e44ad", "#d81b60", "#43a047", "#6d4c41"];
  const NAME_SUGGESTIONS = [
    "bb",
    "rear_axle",
    "main_pivot",
    "shock_top",
    "shock_bot",
    "seatstay_pivot",
    "chainstay_pivot",
    "rocker_pivot",
    "low_rock_arm",
    "low_rock_frame",
    "high_rock_arm",
    "high_rock_frame",
    "link_frame",
    "link_arm",
    "seat_axis_low",
    "seat_collar",
    "head_tube_top",
    "head_tube_bottom",
  ];
  const TOOL_HINTS: Record<Tool, string> = {
    smart:
      "Smart brush: drag along a member; it fills out to the edges where the colour changes. Hold Shift to stop it learning new colours mid-stroke. Right-drag erases.",
    brush: "Brush: paints everything under it, for hidden parts and fixes. Right-drag erases.",
    erase: "Eraser: removes paint from the active member.",
    point:
      "Points: click to add a point to the active member. Click near an existing point to share it (a pivot on two members). Drag to move. Right-click removes it from the active member. Shift-click forces a new point. Untick a point's pivot box to make it a marker: a cosmetic point such as the seatpost axis (two markers on the seat tube centreline, the upper one at the collar). The fork hangs off two markers named head_tube_top and head_tube_bottom: the centres of the top of the head tube (where the steerer leaves it) and the bottom (where the fork crown sits). Then press Snap to edges: it fits the axis angle to the tube's straight edges, which is far more precise than the two clicks.",
  };

  // ---------- State ----------

  let width = $state(0);
  let height = $state(0);
  let photoName = $state("");
  let photoBlob: Blob | null = null;
  let prepared: T.PreparedImage | null = null;

  let members = $state<Member[]>([]);
  let points = $state<LabPoint[]>([]);
  let calibration = $state<Calibration>(emptyCalibration());
  let activeId = $state("");
  const masks = new Map<string, Uint8Array>();
  let outlines = $state.raw<Record<string, T.Pt[][]>>({});

  let tool = $state<Tool>("smart");
  let brushSize = $state(30);
  let tolerance = $state(40);
  let minHole = $state(400);
  let showPhoto = $state(true);
  let photoOpacity = $state(1);
  let showPaint = $state(true);
  let showOutlines = $state(true);
  let showPoints = $state(true);
  let preview = $state(false);

  let view = $state({ s: 1, tx: 0, ty: 0 });
  let cursor = $state<T.Pt | null>(null);
  let selectedPoint = $state("");
  let saveStatus = $state("");
  let undoCount = $state(0);
  let exportText = $state("");
  let exportWarnings = $state<string[]>([]);
  let exportOpen = $state(false);
  let spaceDown = $state(false);

  let viewportEl: HTMLDivElement;
  let photoCanvas: HTMLCanvasElement;
  let paintCanvas: HTMLCanvasElement;
  let paintCtx: CanvasRenderingContext2D | null = null;
  let paintData: ImageData | null = null;

  const active = $derived(members.find((m) => m.id === activeId));
  const paths = $derived(
    Object.fromEntries(Object.entries(outlines).map(([id, loops]) => [id, T.loopsToPath(loops)])),
  );
  const toMm = $derived(pxToMm(points, calibration));
  const memberById = $derived(new Map(members.map((m) => [m.id, m])));

  // ---------- Head tube axis ----------

  const pointNamed = (name: string) =>
    points.find(
      (p) =>
        p.name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_") === name,
    );
  const headTube = $derived.by(() => {
    const top = pointNamed("head_tube_top"),
      bottom = pointNamed("head_tube_bottom");
    return top && bottom ? { top, bottom } : null;
  });
  /** Angle of the head tube axis from the photo's horizontal, degrees (before any calibration rotation). */
  const headTubeAngle = $derived(
    headTube
      ? (Math.atan2(headTube.bottom.y - headTube.top.y, Math.abs(headTube.bottom.x - headTube.top.x)) * 180) /
          Math.PI
      : null,
  );
  /** The last edge fit, drawn on the photo until either head tube point moves. */
  let axisFit = $state.raw<T.AxisFit | null>(null);
  let axisMessage = $state("");

  function snapHeadTube() {
    if (!headTube || !prepared) return;
    const fit = T.fitAxisToEdges(prepared, headTube.top, headTube.bottom);
    if (!fit) {
      axisFit = null;
      axisMessage = "No clean straight edge found. Check the two points are on the head tube's axis.";
      return;
    }
    pushUndo({ kind: "points", before: $state.snapshot(points) });
    headTube.top.x = fit.top.x;
    headTube.top.y = fit.top.y;
    headTube.bottom.x = fit.bottom.x;
    headTube.bottom.y = fit.bottom.y;
    axisFit = fit;
    const used = fit.edges.filter((e) => e.used);
    axisMessage =
      `Turned ${fit.turned.toFixed(2)}° to match ${used.length === 2 ? "both edges" : "one edge"} ` +
      `(${used.map((e) => `${e.points.length} scan lines, ${e.rms.toFixed(2)} px RMS`).join("; ")}).` +
      (fit.edges.length > used.length ? " The other edge isn't straight (a junction?) and was ignored." : "");
    scheduleSave();
  }

  // Forget the drawn fit once the user moves either point.
  $effect(() => {
    if (!headTube || !axisFit) return;
    const { top, bottom } = headTube;
    const f = untrack(() => axisFit)!;
    if (
      Math.hypot(top.x - f.top.x, top.y - f.top.y) > 0.01 ||
      Math.hypot(bottom.x - f.bottom.x, bottom.y - f.bottom.y) > 0.01
    ) {
      axisFit = null;
      axisMessage = "";
    }
  });

  const uid = () => Math.random().toString(36).slice(2, 10);

  // ---------- Photo ----------

  async function loadPhoto(file: Blob, name: string, fresh: boolean) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    width = Math.round(bmp.width * k);
    height = Math.round(bmp.height * k);
    photoName = name;
    await tick(); // let the canvases take the new size
    const ctx = photoCanvas.getContext("2d", { willReadFrequently: true })!;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bmp, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height);
    prepared = T.prepareImage(pixels.data, width, height);
    photoBlob =
      k < 1 ? await new Promise<Blob>((res) => photoCanvas.toBlob((b) => res(b!), "image/png")) : file;
    paintCtx = paintCanvas.getContext("2d")!;
    paintData = paintCtx.createImageData(width, height);
    if (fresh) {
      masks.clear();
      outlines = {};
      undoStack = [];
      undoCount = 0;
      points = [];
      calibration = emptyCalibration();
      members = [];
      addMember("Frame", "frame");
      addMember("Shock", "shock");
      activeId = members[0].id;
      scheduleSave();
    }
    fit();
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (width && !confirm("Load a new photo and start over? The current tracing will be lost.")) return;
    await loadPhoto(file, file.name, true);
  }

  function fit() {
    if (!viewportEl || !width) return;
    const r = viewportEl.getBoundingClientRect();
    const s = Math.min(r.width / width, r.height / height) * 0.95;
    view = { s, tx: (r.width - width * s) / 2, ty: (r.height - height * s) / 2 };
  }

  // ---------- Members ----------

  function addMember(name?: string, kind: MemberKind = "link") {
    const id = uid();
    const used = new Set(members.map((m) => m.color));
    members.push({
      id,
      name: name ?? `Link ${members.filter((m) => m.kind === "link").length + 1}`,
      kind,
      color: COLORS.find((c) => !used.has(c)) ?? COLORS[members.length % COLORS.length],
      visible: true,
      smoothing: 2.5,
    });
    masks.set(id, new Uint8Array(width * height));
    activeId = id;
  }

  function deleteMember(m: Member) {
    if (!confirm(`Delete "${m.name}" and its tracing?`)) return;
    members = members.filter((x) => x.id !== m.id);
    masks.delete(m.id);
    const { [m.id]: _, ...rest } = outlines;
    outlines = rest;
    for (const p of points) p.members = p.members.filter((id) => id !== m.id);
    points = points.filter((p) => p.members.length);
    undoStack = undoStack.filter((u) => u.kind !== "mask" || u.id !== m.id);
    undoCount = undoStack.length;
    if (activeId === m.id) activeId = members[0]?.id ?? "";
    repaint();
    scheduleSave();
  }

  function updateOutline(id: string) {
    const m = members.find((x) => x.id === id);
    const mask = masks.get(id);
    if (!m || !mask) return;
    const loops = T.maskOutline(mask, width, height, {
      smoothing: m.smoothing,
      minHole,
      minIsland: 100,
    });
    outlines = { ...outlines, [id]: loops };
  }

  const updateAllOutlines = () => members.forEach((m) => updateOutline(m.id));

  // ---------- Paint overlay ----------

  function hexToRgb(hex: string): [number, number, number] {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  /** Redraw the coloured paint for a box of pixels (all of them by default). Active member on top. */
  function repaint(box?: T.Box) {
    if (!paintData || !paintCtx) return;
    const x0 = Math.max(0, box?.x0 ?? 0),
      y0 = Math.max(0, box?.y0 ?? 0);
    const x1 = Math.min(width, box?.x1 ?? width),
      y1 = Math.min(height, box?.y1 ?? height);
    if (x1 <= x0 || y1 <= y0) return;
    const layers = members
      .filter((m) => m.visible)
      .sort((a, b) => (a.id === activeId ? 1 : 0) - (b.id === activeId ? 1 : 0))
      .map((m) => ({ mask: masks.get(m.id)!, rgb: hexToRgb(m.color) }))
      .reverse(); // topmost first
    const d = paintData.data;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * width + x;
        let hit: [number, number, number] | null = null;
        for (const l of layers) {
          if (l.mask[i]) {
            hit = l.rgb;
            break;
          }
        }
        const j = i * 4;
        if (hit) {
          d[j] = hit[0];
          d[j + 1] = hit[1];
          d[j + 2] = hit[2];
          d[j + 3] = 120;
        } else d[j + 3] = 0;
      }
    }
    paintCtx.putImageData(paintData, 0, 0, x0, y0, x1 - x0, y1 - y0);
  }

  // Full repaint when colours, visibility or the active member change.
  $effect(() => {
    members.forEach((m) => [m.color, m.visible]);
    activeId;
    untrack(() => repaint());
  });

  // ---------- Undo ----------

  type Undo =
    { kind: "mask"; id: string; box: T.Box; before: Uint8Array } | { kind: "points"; before: LabPoint[] };
  let undoStack: Undo[] = [];
  const MAX_UNDO = 40;

  function pushUndo(u: Undo) {
    undoStack.push(u);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    undoCount = undoStack.length;
  }

  function undo() {
    const u = undoStack.pop();
    undoCount = undoStack.length;
    if (!u) return;
    if (u.kind === "points") points = u.before;
    else {
      const mask = masks.get(u.id);
      if (!mask) return;
      const bw = u.box.x1 - u.box.x0;
      for (let y = u.box.y0; y < u.box.y1; y++) {
        mask.set(u.before.subarray((y - u.box.y0) * bw, (y - u.box.y0 + 1) * bw), y * width + u.box.x0);
      }
      repaint(u.box);
      updateOutline(u.id);
    }
    scheduleSave();
  }

  // ---------- Pointer input ----------

  type Drag =
    | { kind: "pan"; x: number; y: number; tx: number; ty: number }
    | {
        kind: "paint";
        id: string;
        mode: Tool;
        erase: boolean;
        before: Uint8Array;
        box: T.Box;
        palette: T.Palette;
        last: T.Pt;
      }
    | { kind: "point"; id: string; dx: number; dy: number; sx: number; sy: number; moved: boolean };
  let drag: Drag | null = null;

  function toImage(e: PointerEvent | WheelEvent): T.Pt {
    const r = viewportEl.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.tx) / view.s, y: (e.clientY - r.top - view.ty) / view.s };
  }

  function nearestPoint(p: T.Pt, within: number): LabPoint | null {
    let best: LabPoint | null = null,
      bestD = within;
    for (const q of points) {
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d <= bestD) {
        best = q;
        bestD = d;
      }
    }
    return best;
  }

  function nextPointName() {
    const names = new Set(points.map((p) => p.name));
    let k = 1;
    while (names.has(`p${k}`)) k++;
    return `p${k}`;
  }

  function dab(d: Extract<Drag, { kind: "paint" }>, p: T.Pt, learn: boolean) {
    const mask = masks.get(d.id)!;
    let box: T.Box;
    if (d.mode === "smart" && !d.erase) {
      if (learn) d.palette.sample(prepared!, p.x, p.y, Math.max(1, Math.min(3, brushSize * 0.25)), tolerance);
      box = T.smartDab(prepared!, mask, p.x, p.y, brushSize, d.palette, tolerance);
    } else {
      box = T.hardDab({ width, height }, mask, p.x, p.y, brushSize, d.erase ? 0 : 1);
    }
    T.growBox(d.box, box.x0, box.y0, box.x1, box.y1);
    return box;
  }

  function onPointerDown(e: PointerEvent) {
    if (!width) return;
    viewportEl.setPointerCapture(e.pointerId);
    const p = toImage(e);
    if (e.button === 1 || spaceDown) {
      drag = { kind: "pan", x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty };
      return;
    }
    if (!active) return;

    if (tool === "point") {
      const hit = e.shiftKey ? null : nearestPoint(p, SNAP_PX / view.s);
      if (hit && (e.button === 2 || e.altKey)) {
        pushUndo({ kind: "points", before: $state.snapshot(points) });
        hit.members = hit.members.filter((id) => id !== activeId);
        if (!hit.members.length) points = points.filter((q) => q.id !== hit.id);
        scheduleSave();
        return;
      }
      if (e.button !== 0) return;
      pushUndo({ kind: "points", before: $state.snapshot(points) });
      let target = hit;
      if (target) {
        if (!target.members.includes(activeId)) target.members.push(activeId);
      } else {
        points.push({ id: uid(), name: nextPointName(), x: p.x, y: p.y, members: [activeId] });
        target = points[points.length - 1];
      }
      selectedPoint = target.id;
      drag = {
        kind: "point",
        id: target.id,
        dx: target.x - p.x,
        dy: target.y - p.y,
        sx: e.clientX,
        sy: e.clientY,
        moved: false,
      };
      scheduleSave();
      return;
    }

    if (e.button !== 0 && e.button !== 2) return;
    if (!active.visible) active.visible = true;
    const d: Drag = {
      kind: "paint",
      id: active.id,
      mode: tool,
      erase: tool === "erase" || e.button === 2 || e.altKey,
      before: masks.get(active.id)!.slice(),
      box: T.emptyBox(),
      palette: new T.Palette(),
      last: p,
    };
    drag = d;
    repaint(dab(d, p, true));
  }

  function onPointerMove(e: PointerEvent) {
    if (!width) return;
    const p = toImage(e);
    cursor = p;
    if (!drag) return;
    if (drag.kind === "pan") {
      view.tx = drag.tx + e.clientX - drag.x;
      view.ty = drag.ty + e.clientY - drag.y;
    } else if (drag.kind === "paint") {
      const box = T.emptyBox();
      for (const q of T.dabsAlong(drag.last, p, brushSize)) {
        const b = dab(drag, q, !e.shiftKey);
        T.growBox(box, b.x0, b.y0, b.x1, b.y1);
      }
      drag.last = p;
      repaint(box);
    } else {
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 3) return;
      drag.moved = true;
      const id = drag.id;
      const pt = points.find((q) => q.id === id);
      if (pt) {
        pt.x = p.x + drag.dx;
        pt.y = p.y + drag.dy;
      }
    }
  }

  function onPointerUp() {
    const d = drag;
    drag = null;
    if (d?.kind === "paint" && d.box.x1 > d.box.x0) {
      const b = d.box;
      const bw = b.x1 - b.x0;
      const crop = new Uint8Array(bw * (b.y1 - b.y0));
      for (let y = b.y0; y < b.y1; y++) {
        crop.set(d.before.subarray(y * width + b.x0, y * width + b.x1), (y - b.y0) * bw);
      }
      pushUndo({ kind: "mask", id: d.id, box: { ...b }, before: crop });
      updateOutline(d.id);
      scheduleSave();
    } else if (d?.kind === "point" && d.moved) scheduleSave();
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    if (!width) return;
    const r = viewportEl.getBoundingClientRect();
    const mx = e.clientX - r.left,
      my = e.clientY - r.top;
    const k = Math.exp(-e.deltaY * 0.0015);
    const s = Math.min(40, Math.max(0.05, view.s * k));
    const f = s / view.s;
    view = { s, tx: mx - (mx - view.tx) * f, ty: my - (my - view.ty) * f };
  }

  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.closest("input, select, textarea")) return;
    if (e.code === "Space") {
      spaceDown = e.type === "keydown";
      e.preventDefault();
      return;
    }
    if (e.type !== "keydown") return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "s") tool = "smart";
    else if (key === "b") tool = "brush";
    else if (key === "e") tool = "erase";
    else if (key === "p") tool = "point";
    else if (key === "f") fit();
    else if (key === "v") preview = !preview;
    else if (e.key === "[") brushSize = Math.max(2, Math.round(brushSize / 1.2));
    else if (e.key === "]") brushSize = Math.min(300, Math.round(brushSize * 1.2));
    else if (/^[1-9]$/.test(e.key) && members[+e.key - 1]) activeId = members[+e.key - 1].id;
  }

  // ---------- Saving ----------

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleSave() {
    if (!width) return;
    saveStatus = "Unsaved changes";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 800);
  }

  async function save() {
    if (!photoBlob) return;
    const encoded: Record<string, Uint32Array> = {};
    for (const [id, mask] of masks) encoded[id] = T.encodeMask(mask);
    const project: SavedProject = {
      version: 1,
      photo: photoBlob,
      photoName,
      width,
      height,
      members: $state.snapshot(members),
      points: $state.snapshot(points),
      masks: encoded,
      calibration: $state.snapshot(calibration),
    };
    try {
      await saveProject(project);
      saveStatus = "Saved in this browser";
    } catch (err) {
      saveStatus = `Save failed: ${err}`;
    }
  }

  // Autosave after edits made through the side panel (names, kinds, calibration...).
  $effect(() => {
    JSON.stringify(members);
    JSON.stringify(points);
    JSON.stringify(calibration);
    untrack(scheduleSave);
  });

  async function startOver() {
    if (!confirm("Clear the photo and all tracing? This can't be undone.")) return;
    await clearProject();
    location.reload();
  }

  onMount(() => {
    // Added by hand so the wheel handler can stop the page scrolling (needs passive: false).
    viewportEl.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", fit);
    loadProject()
      .then(async (saved) => {
        if (!saved) return;
        await loadPhoto(saved.photo, saved.photoName, false);
        members = saved.members;
        points = saved.points;
        calibration = saved.calibration;
        for (const m of saved.members) {
          const runs = saved.masks[m.id];
          masks.set(m.id, runs ? T.decodeMask(runs, width * height) : new Uint8Array(width * height));
        }
        activeId = members[0]?.id ?? "";
        updateAllOutlines();
        repaint();
        saveStatus = "Loaded from this browser";
      })
      .catch((err) => (saveStatus = `Couldn't load saved work: ${err}`));
    return () => {
      viewportEl.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", fit);
    };
  });

  // ---------- Export ----------

  function openExport() {
    const result = buildExport(photoName, members, points, outlines, calibration, (loops, map) =>
      T.loopsToPath(loops, map, 2),
    );
    exportText = JSON.stringify(result.json, null, 2);
    exportWarnings = result.warnings;
    exportOpen = true;
  }

  function download() {
    const blob = new Blob([exportText], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${photoName.replace(/\.[^.]+$/, "") || "bike"}.lab.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const fmt = (v: number) => v.toFixed(1);
</script>

<svelte:window onkeydown={onKey} onkeyup={onKey} />

<div class="lab">
  <aside>
    <h1>Bike lab</h1>

    <section>
      <label class="file">
        <input type="file" accept="image/*" onchange={(e) => onFile(e.currentTarget.files?.[0])} />
        {width ? "Load a different photo" : "Load a photo"}
      </label>
      {#if photoName}<p class="muted">{photoName} · {width}×{height} px</p>{/if}
    </section>

    {#if width}
      <section>
        <h2>Tool</h2>
        <div class="tools">
          {#each [["smart", "Smart brush", "S"], ["brush", "Brush", "B"], ["erase", "Eraser", "E"], ["point", "Points", "P"]] as [t, label, key]}
            <button class:on={tool === t} onclick={() => (tool = t as Tool)} title="{label} ({key})">
              {label} <kbd>{key}</kbd>
            </button>
          {/each}
        </div>
        <p class="hint">{TOOL_HINTS[tool]}</p>
        {#if tool !== "point"}
          <label class="row">
            Size <input type="range" min="2" max="200" bind:value={brushSize} /> <span>{brushSize}</span>
          </label>
        {/if}
        {#if tool === "smart"}
          <label class="row">
            Tolerance <input type="range" min="5" max="120" bind:value={tolerance} /> <span>{tolerance}</span>
          </label>
        {/if}
        <button onclick={undo} disabled={!undoCount}>Undo <kbd>Ctrl Z</kbd></button>
      </section>

      <section>
        <h2>Members</h2>
        <ul class="members">
          {#each members as m, i (m.id)}
            <li class:active={m.id === activeId}>
              <button class="pick" onclick={() => (activeId = m.id)} title="Select ({i + 1})">{i + 1}</button>
              <input type="color" bind:value={m.color} />
              <input class="name" bind:value={m.name} onfocus={() => (activeId = m.id)} />
              <select bind:value={m.kind}>
                <option value="frame">frame</option>
                <option value="link">link</option>
                <option value="shock">shock</option>
              </select>
              <input type="checkbox" bind:checked={m.visible} title="Show" />
              <button class="x" onclick={() => deleteMember(m)} title="Delete">×</button>
            </li>
          {/each}
        </ul>
        <button onclick={() => addMember()}>Add member</button>
        {#if active}
          <label class="row">
            Smoothing
            <input
              type="range"
              min="0"
              max="12"
              step="0.5"
              bind:value={active.smoothing}
              oninput={() => updateOutline(activeId)}
            />
            <span>{active.smoothing}</span>
          </label>
        {/if}
        <label class="row">
          Fill holes under
          <input type="range" min="0" max="5000" step="50" bind:value={minHole} oninput={updateAllOutlines} />
          <span>{minHole} px²</span>
        </label>
      </section>

      <section>
        <h2>Points</h2>
        {#if headTube}
          <div class="axis">
            Head tube axis {headTubeAngle?.toFixed(2)}° in the photo
            <button onclick={snapHeadTube} title="Fit the axis to the head tube's straight edges">
              Snap to edges
            </button>
            {#if axisMessage}<p class="hint">{axisMessage}</p>{/if}
          </div>
        {/if}
        {#if !points.length}<p class="muted">None yet. Use the Points tool (P).</p>{/if}
        <ul class="points">
          {#each points as p (p.id)}
            <li class:sel={p.id === selectedPoint} class:inactive={!p.members.includes(activeId)}>
              <span class="chips">
                {#each p.members as id}
                  <span
                    class="chip"
                    style:background={memberById.get(id)?.color}
                    title={memberById.get(id)?.name}
                  ></span>
                {/each}
              </span>
              <input
                class="name"
                bind:value={p.name}
                list="point-names"
                onfocus={() => (selectedPoint = p.id)}
              />
              <input
                type="checkbox"
                checked={p.pivot !== false}
                onchange={(e) => (p.pivot = e.currentTarget.checked)}
                title="Pivot. Untick for a cosmetic marker (e.g. the seatpost axis)."
              />
              <span class="muted small">
                {#if toMm}{@const q = toMm(p)}{fmt(q.x)}, {fmt(q.y)} mm{:else}{fmt(p.x)}, {fmt(p.y)} px{/if}
              </span>
              <button
                class="x"
                title="Delete point"
                onclick={() => {
                  pushUndo({ kind: "points", before: $state.snapshot(points) });
                  points = points.filter((q) => q.id !== p.id);
                }}
              >
                ×
              </button>
            </li>
          {/each}
        </ul>
        <datalist id="point-names">
          {#each NAME_SUGGESTIONS as n}<option value={n}></option>{/each}
        </datalist>
      </section>

      <section>
        <h2>Scale to mm</h2>
        <label class="row">
          Origin
          <select bind:value={calibration.origin}>
            <option value="">choose a point (the BB)</option>
            {#each points as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
          </select>
        </label>
        <div class="row">
          <select bind:value={calibration.scaleA}>
            <option value="">point</option>
            {#each points as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
          </select>
          to
          <select bind:value={calibration.scaleB}>
            <option value="">point</option>
            {#each points as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
          </select>
          =
          <input class="num" type="number" bind:value={calibration.scaleMm} placeholder="mm" />
        </div>
        <label class="row">
          Rotate <input class="num" type="number" step="0.1" bind:value={calibration.rotation} /> °
          <span class="muted small">anticlockwise</span>
        </label>
        <label class="row">
          <input type="checkbox" bind:checked={calibration.facesLeft} /> Bike faces left
        </label>
        <p class="muted small">
          {toMm ? "Calibrated: point lists show mm." : "Not calibrated: export will be in px."}
        </p>
      </section>

      <section>
        <h2>View</h2>
        <label class="row">
          <input type="checkbox" bind:checked={showPhoto} /> Photo
          <input type="range" min="0.1" max="1" step="0.05" bind:value={photoOpacity} />
        </label>
        <label class="row"><input type="checkbox" bind:checked={showPaint} /> Paint</label>
        <label class="row"><input type="checkbox" bind:checked={showOutlines} /> Outlines</label>
        <label class="row"><input type="checkbox" bind:checked={showPoints} /> Points</label>
        <label class="row">
          <input type="checkbox" bind:checked={preview} /> Preview: outlines only <kbd>V</kbd>
        </label>
        <button onclick={fit}>Fit to window <kbd>F</kbd></button>
      </section>

      <section>
        <button class="primary" onclick={openExport}>Export JSON</button>
        <button onclick={startOver}>Start over</button>
        <p class="muted small">{saveStatus}</p>
      </section>
    {/if}
  </aside>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="viewport"
    class:pan={spaceDown}
    bind:this={viewportEl}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    onpointerleave={() => (cursor = null)}
    oncontextmenu={(e) => e.preventDefault()}
    ondragover={(e) => e.preventDefault()}
    ondrop={(e) => {
      e.preventDefault();
      onFile(e.dataTransfer?.files[0]);
    }}
  >
    {#if !width}
      <div class="empty">Drop a side-on bike photo here, or use "Load a photo".</div>
    {/if}
    <div
      class="stage"
      class:pixelated={view.s > 2}
      style:width="{width}px"
      style:height="{height}px"
      style:transform="translate({view.tx}px, {view.ty}px) scale({view.s})"
    >
      <canvas
        bind:this={photoCanvas}
        {width}
        {height}
        style:opacity={showPhoto && !preview ? photoOpacity : 0}
      ></canvas>
      <canvas bind:this={paintCanvas} {width} {height} style:opacity={showPaint && !preview ? 1 : 0}></canvas>
      <svg viewBox="0 0 {width} {height}" {width} {height}>
        {#if showOutlines || preview}
          {#each members as m (m.id)}
            {#if m.visible && paths[m.id]}
              <path
                d={paths[m.id]}
                fill={m.color}
                fill-opacity={preview ? 0.85 : 0.15}
                stroke={m.color}
                stroke-width={preview ? 1 : 1.5}
                fill-rule="evenodd"
                vector-effect="non-scaling-stroke"
              />
            {/if}
          {/each}
        {/if}
        {#if showPoints}
          {#each points as p (p.id)}
            {@const r = 6 / view.s}
            <g class:dim={!p.members.includes(activeId)}>
              {#each p.members as id, k}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={r + (p.members.length - k) * (3 / view.s)}
                  fill={memberById.get(id)?.color}
                  stroke="#fff"
                  stroke-width={1 / view.s}
                />
              {/each}
              <circle
                cx={p.x}
                cy={p.y}
                {r}
                stroke-dasharray={p.pivot === false ? `${2 / view.s} ${2 / view.s}` : undefined}
                fill={p.id === selectedPoint ? "#fff" : p.pivot === false ? "#666" : "#111"}
                stroke="#fff"
                stroke-width={1 / view.s}
              />
              <circle cx={p.x} cy={p.y} r={1 / view.s} fill={p.id === selectedPoint ? "#111" : "#fff"} />
              <text x={p.x + r * 2.2} y={p.y - r * 1.2} font-size={12 / view.s} stroke-width={3 / view.s}>
                {p.name}
              </text>
            </g>
          {/each}
        {/if}
        {#if headTube && showPoints}
          {@const { top, bottom } = headTube}
          <line
            class="axis-line"
            x1={top.x + (top.x - bottom.x) * 0.5}
            y1={top.y + (top.y - bottom.y) * 0.5}
            x2={bottom.x + (bottom.x - top.x) * 0.5}
            y2={bottom.y + (bottom.y - top.y) * 0.5}
            vector-effect="non-scaling-stroke"
          />
        {/if}
        {#if axisFit && showPoints}
          {#each axisFit.edges as e}
            <line
              class="edge-line"
              class:unused={!e.used}
              x1={e.a.x}
              y1={e.a.y}
              x2={e.b.x}
              y2={e.b.y}
              vector-effect="non-scaling-stroke"
            />
            {#each e.points as p}
              <circle class="edge-dot" class:unused={!e.used} cx={p.x} cy={p.y} r={1.5 / view.s} />
            {/each}
          {/each}
        {/if}
        {#if cursor && tool !== "point" && !spaceDown}
          <circle
            class="brush"
            cx={cursor.x}
            cy={cursor.y}
            r={brushSize}
            vector-effect="non-scaling-stroke"
          />
        {/if}
      </svg>
    </div>
    {#if width}
      <div class="status">
        {Math.round(view.s * 100)}%
        {#if cursor}
          · {fmt(cursor.x)}, {fmt(cursor.y)} px
          {#if toMm}{@const q = toMm(cursor)} · {fmt(q.x)}, {fmt(q.y)} mm{/if}
        {/if}
        · {active ? `Active: ${active.name}` : "No member selected"} · Wheel zooms, Space or middle-drag pans
      </div>
    {/if}
  </div>
</div>

{#if exportOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="modal-bg" onclick={() => (exportOpen = false)}>
    <div class="modal" onclick={(e) => e.stopPropagation()}>
      <h2>Export</h2>
      {#if exportWarnings.length}
        <ul class="warnings">
          {#each exportWarnings as w}<li>{w}</li>{/each}
        </ul>
      {/if}
      <textarea readonly value={exportText}></textarea>
      <div class="row">
        <button class="primary" onclick={download}>Download</button>
        <button onclick={() => navigator.clipboard.writeText(exportText)}>Copy</button>
        <button onclick={() => (exportOpen = false)}>Close</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .lab {
    display: grid;
    grid-template-columns: 340px 1fr;
    height: 100vh;
    font-size: 14px;
  }

  aside {
    overflow-y: auto;
    padding: 0.75rem 1rem 2rem;
    border-right: 1px solid var(--border);
  }

  h1 {
    font-size: 1.3rem;
    margin: 0 0 0.5rem;
  }

  h2 {
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 0 0 0.4rem;
  }

  section {
    padding: 0.75rem 0;
    border-bottom: 1px solid var(--border);
  }

  button,
  .file {
    font: inherit;
    font-size: 13px;
    padding: 0.3rem 0.6rem;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
    color: var(--text);
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.4;
    cursor: default;
  }

  button.on,
  button.primary {
    background: var(--link);
    border-color: var(--link);
    color: var(--bg);
  }

  .file input {
    display: none;
  }

  .file {
    display: inline-block;
  }

  kbd {
    font-size: 10px;
    opacity: 0.6;
  }

  input,
  select,
  textarea {
    font: inherit;
    font-size: 13px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 3px;
  }

  input[type="range"] {
    flex: 1;
    min-width: 60px;
  }

  input[type="color"] {
    width: 24px;
    height: 22px;
    padding: 0;
    border: none;
  }

  .num {
    width: 5em;
  }

  .tools {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.3rem;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0.4rem 0;
  }

  .hint {
    font-size: 12px;
    color: var(--muted);
    margin: 0.5rem 0;
  }

  .muted {
    color: var(--muted);
  }

  .small {
    font-size: 12px;
  }

  ul {
    list-style: none;
    padding: 0;
    margin: 0 0 0.5rem;
  }

  .members li,
  .points li {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.2rem;
    border-radius: 4px;
  }

  .members li.active {
    background: color-mix(in srgb, var(--link) 15%, transparent);
  }

  .members .name {
    flex: 1;
    min-width: 0;
  }

  .points .name {
    width: 9.5em;
  }

  .points li.inactive {
    opacity: 0.55;
  }

  .points li.sel {
    background: color-mix(in srgb, var(--link) 15%, transparent);
  }

  .pick {
    padding: 0.1rem 0.4rem;
  }

  .x {
    padding: 0 0.4rem;
    border: none;
    background: none;
    color: var(--muted);
  }

  .chips {
    display: flex;
    gap: 2px;
    width: 30px;
  }

  .chip {
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }

  .viewport {
    position: relative;
    overflow: hidden;
    cursor: crosshair;
    touch-action: none;
    background: repeating-conic-gradient(var(--border) 0 25%, var(--bg) 0 50%) 0 0 / 20px 20px;
  }

  .viewport.pan {
    cursor: grab;
  }

  .stage {
    position: absolute;
    top: 0;
    left: 0;
    transform-origin: 0 0;
  }

  .stage > * {
    position: absolute;
    top: 0;
    left: 0;
  }

  .pixelated canvas {
    image-rendering: pixelated;
  }

  svg {
    overflow: visible;
    pointer-events: none;
  }

  svg text {
    fill: #111;
    stroke: #fff;
    paint-order: stroke;
    font-family: var(--font);
  }

  svg .dim {
    opacity: 0.45;
  }

  .axis {
    font-size: 13px;
    margin-bottom: 0.5rem;
  }

  .axis-line {
    stroke: #1a4fa3;
    stroke-width: 1;
    stroke-dasharray: 6 4;
  }

  .edge-line {
    stroke: #2e9e3e;
    stroke-width: 1.5;
  }

  .edge-dot {
    fill: #2e9e3e;
  }

  .edge-line.unused {
    stroke: #d33;
    stroke-dasharray: 3 3;
  }

  .edge-dot.unused {
    fill: #d33;
  }

  .brush {
    fill: none;
    stroke: #000;
    stroke-width: 1;
    stroke-dasharray: 4 3;
    opacity: 0.7;
  }

  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--muted);
    font-size: 1.1rem;
  }

  .status {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 0.3rem 0.75rem;
    font-size: 12px;
    color: var(--muted);
    background: color-mix(in srgb, var(--bg) 85%, transparent);
    pointer-events: none;
  }

  .modal-bg {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.4);
    display: grid;
    place-items: center;
  }

  .modal {
    width: min(800px, 90vw);
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 1rem;
    background: var(--bg);
    border-radius: 6px;
  }

  .modal textarea {
    flex: 1;
    min-height: 50vh;
    font-family: ui-monospace, monospace;
    font-size: 12px;
  }

  .warnings {
    color: #b3541e;
    list-style: disc;
    padding-left: 1.2rem;
  }
</style>
