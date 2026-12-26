<script module lang="ts">
  import _vertexShader from "./vertex.glsl?raw";
  import _fragmentShader from "./fragment.glsl?raw";
  import { PULSE_SWEEP_BAND } from "$lib/generated/shared-constants";
  import openSans from "$lib/assets/OpenSans-VariableFont_wdth,wght.ttf?url";
  import { getLocale } from "$lib/paraglide/runtime";
  import { installTroikaWebGL2AtlasFix } from "$lib/troika-webgl2-atlas";

  // Must run before troika-three-text (`<Text>`) creates its SDF atlas canvas so it
  // gets a WebGL 2 context. Works around Brave dropping ANGLE_instanced_arrays.
  installTroikaWebGL2AtlasFix();

  export const MAX_PULSES = 16;
  export const VOID_FALL_DURATION_MS = 900;
  export const VOID_FALL_DISTANCE = 8;

  /**
   * Byte offsets within each RGBA8 texel of the per-cell metadata texture.
   *
   * The GLSL side sees these as `#define CELL_META_*` constants (see {@link cellMetaDefines}).
   */
  export const CellMetaChannel = {
    Explored: 0,
    Void: 1,
    // 0..255 fall-out progress for explored void cells; 0 = on the map, 255 = fully gone.
    FallProgress: 2,
    // 255 while a chord auto-reveal pulse is sweeping the cell. The shader uses this to render the pulse-sweep gradient (same effect as the clicked cell).
    Revealing: 3,
  } as const;

  /**
   * GLSL `#define` block exposing {@link CellMetaChannel} offsets to shaders.
   */
  export const cellMetaDefines = Object.entries(CellMetaChannel)
    .map(([name, offset]) => {
      const screamingSnakeName = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
      return `#define CELL_META_${screamingSnakeName} ${offset}\n`;
    })
    .join("");

  const fallDefines = `#define VOID_FALL_DISTANCE ${VOID_FALL_DISTANCE.toFixed(1)}\n`;

  export const vertexShader = cellMetaDefines + fallDefines + _vertexShader;
  export const fragmentShader =
    `#define MAX_PULSES ${MAX_PULSES}\n` +
    `#define SWEEP_BAND ${PULSE_SWEEP_BAND.toFixed(6)}\n` +
    cellMetaDefines +
    _fragmentShader;
</script>

<script lang="ts">
  import { cellLabelPlacements } from "./label-connectors";
  import IdleBillboard from "./IdleBillboard.svelte";
  import { TerrainDepthSort } from "./terrain-depth-sort";
  import { buildTerrainLayer } from "./terrain-layer";
  import { SvelteMap, SvelteSet } from "svelte/reactivity";
  import { Pulse } from "$lib/wasm/avoidant_wasm";
  import type { BoardState } from "$lib/multiplayer/types";
  import { PLAYER_COLORS } from "$lib/multiplayer/types";
  import { T, useTask, useThrelte } from "@threlte/core";
  import { interactivity, Text } from "@threlte/extras";
  import {
    BufferAttribute,
    BufferGeometry,
    Color,
    DataTexture,
    DoubleSide,
    Mesh,
    Matrix4,
    NearestFilter,
    RGBAFormat,
    ShaderMaterial,
    UnsignedByteType,
    Vector3,
  } from "three";

  interactivity();

  const { invalidate } = useThrelte();

  interface Props {
    gameState: BoardState;
    owners?: (number | null)[];
    showZeroCounts?: boolean;
    terrain?:
      | { positions: number[]; normals: number[]; cellIndices: number[]; heights: number[] }
      | undefined;
    flat?: boolean;
    surfaceArea?: number;
    interactive?: boolean;
    highlightedCellIndex?: number | undefined;
    onCellClicked?: (cellIndex: number) => void;
  }

  let {
    gameState = $bindable(),
    terrain = undefined,
    flat = false,
    surfaceArea = 0,
    interactive = true,
    highlightedCellIndex = undefined,
    onCellClicked = undefined,
    owners = [],
    showZeroCounts = false,
  }: Props = $props();
  let cells = $derived(gameState?.cells);
  let cellMetadata = $derived(gameState?.cellMetadata);
  let pulses = $derived(gameState?.uiState?.pulses);
  let nowMs = $state(0);

  /**
   * One RGBA8 `DataTexture` of size N×1 holding per-cell metadata.
   *
   * Texel `i` stores the metadata for cell `i`; shaders sample it using `aCellIndex` as the U coordinate, which lets a single byte cover all of a cell's vertices across the terrain and ribbon layers without per-vertex metadata attributes.
   */
  class CellMetaTexture {
    /** Underlying Three.js texture to be bound to shader uniforms. */
    readonly texture: DataTexture;
    /** Backing byte buffer aliased by {@link texture}. Layout: 4 bytes per cell. */
    private readonly data: Uint8Array;
    /** Number of texels/cells. */
    readonly width: number;
    revision = 0;

    fallProgress(cellIndex: number): number {
      return this.data[cellIndex * 4 + CellMetaChannel.FallProgress] / 255;
    }

    /**
     * Allocate a cell metadata texture.
     */
    constructor(cellCount: number) {
      // Enforce a minimum width of 1 so the texture is always in a valid GPU-bindable state.
      this.width = Math.max(1, cellCount);
      this.data = new Uint8Array(this.width * 4);
      this.texture = new DataTexture(this.data, this.width, 1, RGBAFormat, UnsignedByteType);
      this.texture.minFilter = NearestFilter;
      this.texture.magFilter = NearestFilter;
      this.texture.generateMipmaps = false;
      this.texture.needsUpdate = true;
    }

    /**
     * Mark cell `cellIndex` as explored or unexplored.
     *
     * Call {@link flush} once after a batch of updates to schedule the GPU upload.
     */
    setExplored(cellIndex: number, value: boolean): void {
      this.data[cellIndex * 4 + CellMetaChannel.Explored] = value ? 255 : 0;
    }

    /**
     * Mark cell `cellIndex` as void (renders as a hole) or solid.
     *
     * Call {@link flush} once after a batch of updates to schedule the GPU upload.
     */
    setVoid(cellIndex: number, value: boolean): void {
      this.data[cellIndex * 4 + CellMetaChannel.Void] = value ? 255 : 0;
    }

    /**
     * Write the falling progress for an explored void cell.
     *
     * @param progress - Normalized fall progress in `[0, 1]`.
     */
    setFallProgress(cellIndex: number, progress: number): void {
      const byte = Math.max(0, Math.min(255, Math.round(progress * 255)));
      this.data[cellIndex * 4 + CellMetaChannel.FallProgress] = byte;
    }

    /**
     * Mark cell `cellIndex` as currently being revealed by a chord pulse.
     */
    setRevealing(cellIndex: number, value: boolean): void {
      this.data[cellIndex * 4 + CellMetaChannel.Revealing] = value ? 255 : 0;
    }

    /** Mark the texture dirty so Three.js re-uploads it on the next frame. */
    flush(): void {
      this.revision++;
      this.texture.needsUpdate = true;
    }

    /** Release the underlying GPU resources. */
    dispose(): void {
      this.texture.dispose();
    }
  }

  // Each cell's vertices are pulled toward its 3D centroid (in the cell's tangent plane) by a constant distance (`CELL_GAP_HALF_WIDTH`). The total visible gap width is ~2× this value.
  const CELL_GAP_HALF_WIDTH = 0.08;
  const cellRadius = $derived(
    Math.sqrt(Math.max(0, surfaceArea) / (Math.PI * Math.max(1, $cells.length))),
  );
  const cellNormalsByIndex = $derived.by(() => {
    const arr = new Float32Array($cells.length * 3);
    for (let i = 0; i < $cells.length; i++) {
      const n = $cells[i].normal;
      arr[i * 3 + 0] = n[0];
      arr[i * 3 + 1] = n[1];
      arr[i * 3 + 2] = n[2];
    }
    return arr;
  });
  const terrainGeometry = $derived(
    buildTerrainLayer(
      terrain,
      cellNormalsByIndex,
      $cells.map((cell) => cell.vertices),
      flat,
      CELL_GAP_HALF_WIDTH,
    ),
  );
  const cellMeta = $derived(new CellMetaTexture($cells.length));

  let fallStart = new SvelteMap<number, number>();
  let fellCells = new SvelteSet<number>();
  $effect(() => {
    // Reset every time a fresh metadata texture is built.
    void cellMeta;
    fallStart = new SvelteMap<number, number>();
    fellCells = new SvelteSet<number>();
  });

  // Dispose old GPU buffers when geometry / metadata texture is rebuilt.
  $effect(() => {
    const layer = terrainGeometry;
    const meta = cellMeta;
    return () => {
      layer.dispose();
      meta.dispose();
    };
  });

  const ownershipTexture = $derived.by(() => {
    const texture = new DataTexture(
      new Uint8Array(cellMeta.width * 4),
      cellMeta.width,
      1,
      RGBAFormat,
      UnsignedByteType,
    );
    texture.minFilter = NearestFilter;
    texture.magFilter = NearestFilter;
    return texture;
  });
  $effect(() => {
    const texture = ownershipTexture;
    const data = texture.image.data as Uint8Array;
    data.fill(0);
    owners.forEach((owner, index) => {
      if (owner === null || index >= $cells.length) return;
      const color = new Color(PLAYER_COLORS[owner]);
      data.set(
        [
          Math.round(color.r * 255),
          Math.round(color.g * 255),
          Math.round(color.b * 255),
          owner + 1,
        ],
        index * 4,
      );
    });
    texture.needsUpdate = true;
    invalidate();
  });
  $effect(() => {
    const texture = ownershipTexture;
    return () => texture.dispose();
  });

  let terrainMaterial = $derived(
    new ShaderMaterial({
      vertexShader,
      fragmentShader,
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      // Triangle sorting handles both sides together, including concave hills.
      forceSinglePass: true,
      uniforms: {
        uTransparentPass: { value: true },
        elevationMin: { value: gameState.elevationMin },
        elevationMax: { value: gameState.elevationMax },
        uCellMeta: { value: cellMeta.texture },
        uOwnership: { value: ownershipTexture },
        uCellMetaSize: { value: cellMeta.width },
        pulseCount: { value: 0 },
        pulseTimers: { value: new Array(MAX_PULSES).fill(0) },
        pulsePositions: {
          value: new Array(MAX_PULSES).fill(null).map(() => new Vector3()),
        },
        pulseOriginCells: { value: new Array(MAX_PULSES).fill(-1) },
        pulseIsRemote: { value: new Array(MAX_PULSES).fill(0) },
        pulseMaxRadii: { value: new Array(MAX_PULSES).fill(0) },
        uHighlightedCell: { value: -1 },
        uTime: { value: 0 },
      },
    }),
  );

  // Dispose materials when re-derived.
  $effect(() => {
    const material = terrainMaterial;
    return () => {
      material.dispose();
    };
  });

  // Opaque revealed cells populate depth first. The transparent pass blends
  // unexplored/falling cells against that depth without blocking later layers.
  const opaqueMaterial = $derived(
    new ShaderMaterial({
      vertexShader,
      fragmentShader,
      side: DoubleSide,
      transparent: false,
      depthWrite: true,
      uniforms: { ...terrainMaterial.uniforms, uTransparentPass: { value: false } },
    }),
  );
  $effect(() => {
    const material = opaqueMaterial;
    return () => material.dispose();
  });
  const opaqueMesh = $derived(new Mesh(terrainGeometry, opaqueMaterial));
  let terrainMesh = $derived.by(() => {
    const mesh = new Mesh(terrainGeometry, terrainMaterial);
    const sorter = new TerrainDepthSort(terrainGeometry);
    const meta = cellMeta;
    const view = new Matrix4();
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      view.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      sorter.update(view, meta.revision, (cell) => meta.fallProgress(cell) * VOID_FALL_DISTANCE);
    };
    return mesh;
  });

  const LABEL_LIFT_FACTOR = 0.4;
  const labelPlacements = $derived(
    cellLabelPlacements(
      terrainGeometry,
      $cells.map((cell) => new Vector3(...cell.normal)),
      cellRadius * LABEL_LIFT_FACTOR,
    ),
  );
  const cellLabelAnchors = $derived(labelPlacements.map((placement) => placement?.anchor));

  // Keep connectors in world space: only the text should turn to face the camera.
  // Batch all visible labels into one draw call, with depth testing so lines on
  // the far side of the map remain hidden behind the terrain.
  const labelConnectorGeometry = $derived.by(() => {
    const points: Vector3[] = [];
    const colors: number[] = [];
    for (let i = 0; i < $cellMetadata.length; i++) {
      const entry = $cellMetadata[i];
      const anchor = cellLabelAnchors[i];
      const surface = labelPlacements[i]?.surface;
      if (
        !entry.isExplored ||
        entry.isVoid ||
        (!showZeroCounts && entry.voidNeighborCount <= 0) ||
        !anchor ||
        !surface
      )
        continue;
      points.push(surface, new Vector3(anchor.x, anchor.y, anchor.z));
      const color = new Color(
        LABEL_COLORS[Math.min(entry.voidNeighborCount, LABEL_COLORS.length - 1)],
      );
      colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
    }
    const geometry = new BufferGeometry().setFromPoints(points);
    geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
    return geometry;
  });
  $effect(() => {
    const geometry = labelConnectorGeometry;
    return () => geometry.dispose();
  });

  const LABEL_COLORS = [
    "#0f172a",
    "#1d4ed8",
    "#15803d",
    "#b91c1c",
    "#1e3a8a",
    "#7c2d12",
    "#0e7490",
    "#111827",
    "#374151",
  ];

  // Push cell metadata to the DataTexture used by shaders which sample it using `aCellIndex` so a single byte covers all of a cell's vertices in all three layers.
  $effect(() => {
    if ($cells.length === 0) return;
    if (!$cellMetadata) return;

    const meta = cellMeta;
    const now = performance.now();
    for (let i = 0; i < $cellMetadata.length; i++) {
      const entry = $cellMetadata[i];
      meta.setExplored(i, entry.isExplored);
      meta.setVoid(i, entry.isVoid);
      meta.setRevealing(i, entry.isRevealing);
      // Initiate the fall animation the first time we see a void cell as explored. `fellCells` records cells that have already completed their fall so subsequent re-runs of this effect (e.g. unrelated metadata changes) don't restart the animation.
      if (entry.isExplored && entry.isVoid && !fallStart.has(i) && !fellCells.has(i)) {
        fallStart.set(i, now);
      }
    }
    meta.flush();
    invalidate();
  });

  const pulsesArray = $derived(
    Array.from($pulses)
      .reverse()
      .slice(0, MAX_PULSES)
      .concat(Array(Math.max(0, MAX_PULSES - $pulses.length)).fill(Pulse.nullPulse())),
  );
  let pulseTimersUniform = $derived(
    pulsesArray.map((p) => {
      if (p.id < 0) return 0;
      const elapsed = Math.max(0, nowMs - p.createdAtMs);
      const duration = Math.max(1, p.durationMs);
      return Math.min(1, elapsed / duration);
    }),
  );
  let pulsePositionsUniform = $derived(
    pulsesArray.map((p) => new Vector3(p.position[0], p.position[1], p.position[2])),
  );
  let pulseOriginCellsUniform = $derived(pulsesArray.map((p) => p.originCell));
  let pulseIsRemoteUniform = $derived(pulsesArray.map((p) => (p.isRemote ? 1 : 0)));
  let pulseMaxRadiiUniform = $derived(pulsesArray.map((p) => p.maxRadius));

  $effect(() => {
    terrainMaterial.uniforms.pulseCount.value = Math.min($pulses.length, MAX_PULSES);
    terrainMaterial.uniforms.pulseTimers.value = pulseTimersUniform;
    terrainMaterial.uniforms.pulsePositions.value = pulsePositionsUniform;
    terrainMaterial.uniforms.pulseOriginCells.value = pulseOriginCellsUniform;
    terrainMaterial.uniforms.pulseIsRemote.value = pulseIsRemoteUniform;
    terrainMaterial.uniforms.pulseMaxRadii.value = pulseMaxRadiiUniform;
    terrainMaterial.uniforms.uHighlightedCell.value =
      highlightedCellIndex === undefined ? -1 : highlightedCellIndex;
    terrainMaterial.uniforms.uTime.value = nowMs;
    invalidate();
  });

  function handleTerrainClick(event: { point: Vector3; face: { a: number } | null }) {
    if (!interactive) return;
    if (!event.face || $cells.length === 0) return;
    const aCellIndexArr = terrainGeometry.attributes.aCellIndex.array as Float32Array;
    const cellIndex = aCellIndexArr[event.face.a];
    if (cellIndex === undefined) return;
    gameState.queueExplorePulse(cellIndex, event.point.x, event.point.y, event.point.z);
    onCellClicked?.(cellIndex);
  }
  useTask(
    () => {
      const now = performance.now();
      nowMs = now;
      if (fallStart.size > 0) {
        const meta = cellMeta;
        for (const [cellIndex, startMs] of fallStart) {
          const progress = Math.min(1, (now - startMs) / VOID_FALL_DURATION_MS);
          meta.setFallProgress(cellIndex, progress);
          if (progress >= 1) {
            fallStart.delete(cellIndex);
            fellCells.add(cellIndex);
          }
        }
        meta.flush();
      }
      invalidate();
    },
    {
      autoInvalidate: false,
      running: () => $pulses.length > 0 || fallStart.size > 0 || highlightedCellIndex !== undefined,
    },
  );
</script>

<T is={opaqueMesh} />
<T is={terrainMesh} name="terrain" onclick={handleTerrainClick} />
<T.LineSegments geometry={labelConnectorGeometry}>
  <T.LineBasicMaterial vertexColors depthWrite={false} />
</T.LineSegments>

{#each $cellMetadata as entry, i (i)}
  {#if entry.isExplored && !entry.isVoid && (showZeroCounts || entry.voidNeighborCount > 0)}
    {@const anchor = cellLabelAnchors[i]}
    {#if anchor}
      <IdleBillboard position={[anchor.x, anchor.y, anchor.z]}>
        <Text
          text={entry.voidNeighborCount.toLocaleString(getLocale())}
          font={openSans}
          fontSize={cellRadius * 0.7}
          color={LABEL_COLORS[Math.min(entry.voidNeighborCount, LABEL_COLORS.length - 1)]}
          anchorX="center"
          anchorY="middle"
          outlineWidth={cellRadius * 0.04}
          outlineColor="#f8fafc"
        />
      </IdleBillboard>
    {/if}
  {/if}
{/each}
