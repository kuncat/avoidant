<script module lang="ts">
  import vertex from "./stage-vertex.glsl?raw";
  import fragment from "./stage-fragment.glsl?raw";
  import { GLYPHS, PATTERN_TILE, PATTERN_TILES } from "$lib/stage/atlas";

  /** Reveal rings drawn at once. Later reveals replace the oldest. */
  const MAX_PULSES = 4;
  const FALL_DISTANCE = 8;
  const FALL_MS = 900;
  /** A cell takes this long to turn from hidden to open once the sweep reaches it. */
  const OPEN_MS = 180;
  const CELL_GAP_HALF_WIDTH = 0.08;
  const CELLS_PER_ROW = 128;
  const LABEL_LIFT = 0.4;

  const terrainVertex =
    `#define MAX_PULSES ${MAX_PULSES}\n#define VOID_FALL_DISTANCE ${FALL_DISTANCE.toFixed(1)}\n` +
    vertex;
  const terrainFragment =
    `#define PATTERN_TILE ${PATTERN_TILE.toFixed(1)}\n#define PATTERN_TILES ${PATTERN_TILES.toFixed(1)}\n` +
    fragment;
  // Every void count is one square that faces the camera, cut from one picture of the digits.
  const labelVertex = `
    attribute vec2 aCorner;
    attribute float aGlyph;
    attribute vec3 aOutward;
    uniform float uSize;
    varying vec2 vUv;
    void main() {
      vec4 seen = modelViewMatrix * vec4(position, 1.0);
      // Hidden counts, and counts on the side facing away, are not drawn.
      if (aGlyph < 0.0 || dot(normalMatrix * aOutward, seen.xyz) > 0.0) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      seen.xy += aCorner * uSize * 0.5;
      vUv = vec2((aGlyph + aCorner.x * 0.5 + 0.5) / ${GLYPHS.toFixed(1)}, aCorner.y * 0.5 + 0.5);
      gl_Position = projectionMatrix * seen;
    }`;
  const labelFragment = `
    uniform sampler2D uGlyphs;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(uGlyphs, vUv);
      if (texel.a < 0.02) discard;
      gl_FragColor = texel;
    }`;
</script>

<script lang="ts">
  import openSans from "$lib/assets/OpenSans-VariableFont_wdth,wght.ttf?url";
  import { getLocale } from "$lib/paraglide/runtime";
  import { PLAYER_COLORS, type MatchSnapshot } from "$lib/multiplayer/types";
  import { revealSweep } from "$lib/multiplayer/reveal";
  import { LABEL_COLORS, glyphAtlas, patternAtlas } from "$lib/stage/atlas";
  import { Rig, type Arena, type Director } from "$lib/stage/director";
  import type { MapData } from "$lib/wasm/avoidant_wasm";
  import { cellLabelPlacements } from "./label-connectors";
  import { buildTerrainLayer } from "./terrain-layer";
  import { T, useTask, useThrelte } from "@threlte/core";
  import { onMount, untrack } from "svelte";
  import {
    BufferAttribute,
    BufferGeometry,
    CanvasTexture,
    Color,
    DataTexture,
    DoubleSide,
    LineBasicMaterial,
    LineSegments,
    LinearFilter,
    LinearMipmapNearestFilter,
    Mesh,
    NearestFilter,
    PerspectiveCamera,
    RedFormat,
    RGBAFormat,
    ShaderMaterial,
    UnsignedByteType,
    Vector2,
    Vector3,
    Vector4,
  } from "three";

  let {
    geometry,
    flat,
    arena,
    director,
    snapshot,
    onframe,
  }: {
    geometry: MapData;
    flat: boolean;
    arena: Arena;
    director: Director;
    snapshot: MatchSnapshot;
    /** Called after every frame with the milliseconds since the one before. */
    onframe?: (elapsed: number) => void;
  } = $props();

  const { camera, size } = useThrelte();
  // The map never changes under a mounted scene: a new map mounts a new scene.
  const map = untrack(() => geometry);
  const count = map.cells.length;
  const rig = new Rig(untrack(() => arena));

  const normals = new Float32Array(count * 3);
  map.cells.forEach((cell, i) => normals.set(cell.normal, i * 3));
  const terrain = buildTerrainLayer(
    map.terrain,
    normals,
    map.cells.map((cell) => cell.vertices),
    untrack(() => flat),
    CELL_GAP_HALF_WIDTH,
  );
  const cellRadius = Math.sqrt(Math.max(0, map.surfaceArea) / (Math.PI * Math.max(1, count)));

  // One texel a cell, in rows, twice over: what each cell shows, then whose it is. Rows keep
  // the texture within what a TV's graphics chip holds, however many cells the map has.
  const rows = Math.ceil(count / CELLS_PER_ROW);
  const owned = rows * CELLS_PER_ROW;
  const state = new Uint8Array(owned * 8);
  const cells = new DataTexture(state, CELLS_PER_ROW, rows * 2, RGBAFormat, UnsignedByteType);
  cells.minFilter = cells.magFilter = NearestFilter;
  const drawn = patternAtlas();
  const patterns = new DataTexture(drawn.data, drawn.width, drawn.height, RedFormat);
  patterns.minFilter = patterns.magFilter = NearestFilter;
  patterns.needsUpdate = true;

  const pulseUniform = Array.from({ length: MAX_PULSES }, () => new Vector4());
  const pulseStrength = new Array<number>(MAX_PULSES).fill(0);
  const light = new Vector3(0, 1, 0);
  const terrainMaterial = new ShaderMaterial({
    vertexShader: terrainVertex,
    fragmentShader: terrainFragment,
    // The inside of the far side shows through the holes voids leave.
    side: DoubleSide,
    uniforms: {
      uCells: { value: cells },
      uCellGrid: { value: new Vector2(CELLS_PER_ROW, rows) },
      uPatterns: { value: patterns },
      uLight: { value: light },
      uElevationMin: { value: 0 },
      uElevationMax: { value: 6 },
      uPulseCount: { value: 0 },
      uPulses: { value: pulseUniform },
      uPulseStrength: { value: pulseStrength },
      uBorder: { value: 0.04 },
      uSoft: { value: 0.04 },
    },
  });
  const terrainMesh = new Mesh(terrain, terrainMaterial);
  terrainMesh.frustumCulled = false;

  // Void counts and the lines that tie them to their cells: one mesh each, every cell given
  // its place once, shown or hidden by what the cell holds.
  const placements = cellLabelPlacements(
    terrain,
    map.cells.map((cell) => new Vector3(...cell.normal)),
    cellRadius * LABEL_LIFT,
  );
  const labelPositions = new Float32Array(count * 12);
  const labelCorners = new Float32Array(count * 8);
  const labelOutward = new Float32Array(count * 12);
  const labelGlyphs = new Float32Array(count * 4).fill(-1);
  const labelIndex = new Uint32Array(count * 6);
  const tiePositions = new Float32Array(count * 6);
  const tieColors = new Float32Array(count * 6);
  placements.forEach((placement, i) => {
    if (!placement) return;
    const { anchor } = placement;
    for (let corner = 0; corner < 4; corner++) {
      labelPositions.set([anchor.x, anchor.y, anchor.z], i * 12 + corner * 3);
      labelOutward.set(map.cells[i].normal, i * 12 + corner * 3);
      labelCorners.set([corner % 2 ? 1 : -1, corner < 2 ? -1 : 1], i * 8 + corner * 2);
    }
    labelIndex.set(
      [0, 1, 2, 2, 1, 3].map((corner) => i * 4 + corner),
      i * 6,
    );
  });
  const labelGeometry = new BufferGeometry();
  labelGeometry.setAttribute("position", new BufferAttribute(labelPositions, 3));
  labelGeometry.setAttribute("aCorner", new BufferAttribute(labelCorners, 2));
  labelGeometry.setAttribute("aOutward", new BufferAttribute(labelOutward, 3));
  const glyphAttribute = new BufferAttribute(labelGlyphs, 1);
  labelGeometry.setAttribute("aGlyph", glyphAttribute);
  labelGeometry.setIndex(new BufferAttribute(labelIndex, 1));
  const labelMaterial = new ShaderMaterial({
    vertexShader: labelVertex,
    fragmentShader: labelFragment,
    transparent: true,
    depthWrite: false,
    uniforms: { uGlyphs: { value: null }, uSize: { value: cellRadius * 1.1 } },
  });
  const labels = new Mesh(labelGeometry, labelMaterial);
  labels.frustumCulled = false;
  labels.visible = false;
  labels.renderOrder = 2;
  const tieGeometry = new BufferGeometry();
  const tieAttribute = new BufferAttribute(tiePositions, 3);
  tieGeometry.setAttribute("position", tieAttribute);
  const tieColorAttribute = new BufferAttribute(tieColors, 3);
  tieGeometry.setAttribute("color", tieColorAttribute);
  const ties = new LineSegments(
    tieGeometry,
    new LineBasicMaterial({ vertexColors: true, depthWrite: false }),
  );
  ties.frustumCulled = false;
  ties.renderOrder = 1;
  const tieColor = LABEL_COLORS.map((hex) => new Color(hex));

  // What each cell is doing: when the sweep reaches it, and what it turns out to hold.
  const openAt = new Float64Array(count).fill(Infinity);
  const isVoid = new Uint8Array(count);
  const counts = new Int8Array(count).fill(-1);
  // Cells still changing; plain bookkeeping the frame loop reads.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const moving = new Set<number>();
  let pulses: { x: number; y: number; z: number; reach: number; start: number; ms: number }[] = [];
  const playerBytes = PLAYER_COLORS.map((hex) => {
    const color = new Color(hex);
    return [Math.round(color.r * 255), Math.round(color.g * 255), Math.round(color.b * 255)];
  });
  let shown: MatchSnapshot | undefined;
  let showZero = false;

  function label(cell: number, visible: boolean) {
    const glyph = visible ? Math.min(counts[cell], GLYPHS - 1) : -1;
    labelGlyphs.fill(glyph, cell * 4, cell * 4 + 4);
    glyphAttribute.needsUpdate = true;
    const placement = placements[cell];
    if (!placement) return;
    const { surface, anchor } = placement;
    // A hidden line has no length.
    const end = visible ? anchor : surface;
    tiePositions.set([surface.x, surface.y, surface.z, end.x, end.y, end.z], cell * 6);
    tieAttribute.needsUpdate = true;
    if (visible) {
      const color = tieColor[glyph];
      tieColors.set([color.r, color.g, color.b, color.r, color.g, color.b], cell * 6);
      tieColorAttribute.needsUpdate = true;
    }
  }

  function show(next: MatchSnapshot, now: number) {
    const opened: number[] = [];
    showZero = next.options.floodLimit !== null;
    next.cells.forEach((cell, i) => {
      const texel = (owned + i) * 4;
      if (cell.owner === null) state[texel + 3] = 0;
      else {
        state.set(playerBytes[cell.owner], texel);
        state[texel + 3] = cell.owner + 1;
      }
      if (!cell.revealed || openAt[i] !== Infinity) return;
      isVoid[i] = cell.isVoid ? 1 : 0;
      counts[i] = cell.isVoid ? -1 : (cell.count ?? 0);
      if (shown) opened.push(i);
      else {
        // What was open before the screen joined is simply there.
        openAt[i] = -Infinity;
        state[i * 4] = 255;
        state[i * 4 + 1] = cell.isVoid ? 255 : 0;
        label(i, !cell.isVoid && (showZero || counts[i] > 0));
      }
    });
    if (opened.length) {
      const origin = opened.find((i) => next.cells[i].owner !== null) ?? opened[0];
      const sweep = revealSweep(map.cells, opened, origin);
      pulses.push({
        x: sweep.position[0],
        y: sweep.position[1],
        z: sweep.position[2],
        reach: sweep.maxRadius,
        start: now,
        ms: sweep.durationMs,
      });
      pulses = pulses.slice(-MAX_PULSES);
      for (const { cell, afterMs } of sweep.finishes) {
        openAt[cell] = now + afterMs;
        moving.add(cell);
      }
    }
    cells.needsUpdate = true;
    shown = next;
  }
  $effect(() => {
    const next = snapshot;
    untrack(() => {
      if (!shown || next.revision > shown.revision) show(next, performance.now());
    });
  });

  let last = 0;
  useTask((delta) => {
    const now = performance.now();
    const view = $camera;
    if (!(view instanceof PerspectiveCamera)) return;

    arena.aspect = $size.width / Math.max(1, $size.height);
    arena.fov = (view.fov * Math.PI) / 180;
    rig.aim(director.shot(now));
    const pose = rig.step(Math.min(delta, 0.1));
    view.position.set(...pose.position);
    view.up.set(...pose.up);
    view.lookAt(...pose.target);
    // Lit from over the camera's shoulder, so the shape turns under the light as it moves.
    light
      .set(...rig.from)
      .addScaledVector(view.up, 0.6)
      .normalize();
    // The outline is never thinner than a pixel, however far the camera is.
    const pixel = (2 * Math.tan(arena.fov / 2) * rig.distance) / Math.max(1, $size.height);
    terrainMaterial.uniforms.uBorder.value = Math.max(0.04, 1.1 * pixel);
    terrainMaterial.uniforms.uSoft.value = Math.max(0.02, pixel);

    if (moving.size) {
      for (const cell of moving) {
        const since = now - openAt[cell];
        if (since < 0) continue;
        const open = Math.min(1, since / OPEN_MS);
        const fall = isVoid[cell] ? Math.min(1, since / FALL_MS) : 0;
        state[cell * 4] = Math.round(open * 255);
        state[cell * 4 + 1] = Math.round(fall * 255);
        if (open >= 1 && (!isVoid[cell] || fall >= 1)) {
          moving.delete(cell);
          label(cell, !isVoid[cell] && (showZero || counts[cell] > 0));
        }
      }
      cells.needsUpdate = true;
    }
    pulses = pulses.filter((pulse) => now - pulse.start < pulse.ms);
    terrainMaterial.uniforms.uPulseCount.value = pulses.length;
    pulses.forEach((pulse, i) => {
      const progress = (now - pulse.start) / pulse.ms;
      pulseUniform[i].set(pulse.x, pulse.y, pulse.z, progress * pulse.reach);
      pulseStrength[i] = 1 - progress;
    });

    if (last) onframe?.(now - last);
    last = now;
  });

  onMount(() => {
    let disposed = false;
    let glyphs: CanvasTexture | undefined;
    const face = new FontFace("Avoidant Counts", `url("${openSans}")`, { weight: "700" });
    void face.load().then(() => {
      if (disposed) return;
      document.fonts.add(face);
      glyphs = new CanvasTexture(glyphAtlas("Avoidant Counts", getLocale()));
      glyphs.minFilter = LinearMipmapNearestFilter;
      glyphs.magFilter = LinearFilter;
      labelMaterial.uniforms.uGlyphs.value = glyphs;
      labels.visible = true;
    });
    return () => {
      disposed = true;
      terrain.dispose();
      terrainMaterial.dispose();
      cells.dispose();
      patterns.dispose();
      labelGeometry.dispose();
      labelMaterial.dispose();
      glyphs?.dispose();
      tieGeometry.dispose();
      ties.material.dispose();
    };
  });
</script>

<T.PerspectiveCamera makeDefault fov={50} near={1} far={1000} />
<T is={terrainMesh} />
<T is={ties} />
<T is={labels} />
