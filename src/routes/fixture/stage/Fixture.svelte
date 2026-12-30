<script lang="ts">
  // Plays a scripted match on the shared screen's stage, or on the phone's board turning at a
  // steady rate, and counts frames. `window.stage.read()` returns the figures since the last
  // `window.stage.reset()`.
  import { onMount } from "svelte";
  import { writable } from "svelte/store";
  import { Canvas, T } from "@threlte/core";
  import { WebGLRenderer } from "three";
  import Board from "$lib/components/board.svelte";
  import MatchStage from "$lib/components/MatchStage.svelte";
  import Turning from "./Turning.svelte";
  import mapOptions from "$lib/multiplayer/maps.json";
  import type { BoardState, MatchSnapshot } from "$lib/multiplayer/types";
  import { generateMap } from "$lib/workers/mapgen-client";
  import init, {
    type CellMetadataEntry,
    type GameOptions,
    type MapCell,
    type MapData,
  } from "$lib/wasm/avoidant_wasm";

  function required(name: string): string {
    const value = new URLSearchParams(location.search).get(name);
    if (value === null) throw new Error(`The stage fixture needs ?${name}=`);
    return value;
  }
  const mapName = required("map");
  const players = Number(required("players"));
  /** Milliseconds between scripted moves. */
  const every = Number(required("every"));
  const pixels = Number(required("pixels"));
  const antialias = required("antialias") === "1";
  /** `stage`, or `board` for the phone's renderer. */
  const renderer = required("renderer");
  /** Cells open before the first frame. */
  const opened = Number(required("opened"));
  /** How finely each cell's surface is cut into triangles. */
  const subdivisions = Number(required("subdivisions"));

  let geometry = $state.raw<MapData>();
  // Snapshots and maps are replaced whole and never changed in place: no deep tracking.
  let snapshot = $state.raw<MatchSnapshot>();
  let board = $state<BoardState>();
  let failure = $state("");
  const frames: number[] = [];
  const said: string[] = [];
  let holdSpeech = false;
  let finishSpeech: (() => void) | undefined;
  let cancellations = 0;
  const frame = (elapsed: number) => frames.push(elapsed);

  /** A stream of numbers that is the same on every run. */
  let seed = 7;
  function random() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }
  function move(map: MapData, voids: boolean[], now: MatchSnapshot, player: number): MatchSnapshot {
    const hidden = now.cells.flatMap((c, i) => (c.revealed ? [] : [i]));
    if (!hidden.length) return { ...now, revision: now.revision + 1, finished: true };
    // Mostly play beside what is open, as people do.
    const frontier = hidden.filter((i) =>
      map.cells[i].neighbors.some((n) => now.cells[n].revealed),
    );
    const from = frontier.length && random() < 0.8 ? frontier : hidden;
    const first = from[Math.floor(random() * from.length)];
    const cells = now.cells.map((c) => ({ ...c }));
    const next = now.players.map((p) => ({ ...p }));
    next[player].sequence++;
    const count = (i: number) => map.cells[i].neighbors.filter((n) => voids[n]).length;
    if (voids[first]) {
      cells[first] = { revealed: true, isVoid: true, owner: null };
      next[player].voids++;
    } else {
      const queue = [first];
      while (queue.length) {
        const i = queue.pop() as number;
        if (cells[i].revealed || voids[i]) continue;
        cells[i] = { revealed: true, count: count(i), owner: player };
        next[player].score++;
        next[player].claims++;
        if (count(i) === 0) queue.push(...map.cells[i].neighbors);
      }
    }
    return {
      ...now,
      revision: now.revision + 1,
      turn: (player + 1) % players,
      players: next,
      cells,
    };
  }

  onMount(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    void (async () => {
      await init();
      // A catalog map by name, or `name@cells` for that map's shape at another size.
      const [base, size] = mapName.split("@");
      const listed = (mapOptions as Record<string, GameOptions>)[base];
      if (!listed) throw new Error(`No map named ${base}`);
      const options = size ? { ...listed, numCells: Number(size) } : listed;
      const map = await generateMap({ ...options, terrainSubdivisions: subdivisions });
      const voids = map.cells.map(() => random() < 0.15);
      let now: MatchSnapshot = {
        version: 1,
        revision: 1,
        started: true,
        finished: false,
        turn: 0,
        turnDeadline: 0,
        deadline: 0,
        startedAt: 0,
        finishedAt: null,
        hosted: true,
        play: 0,
        options: { mode: "territory", bordering: false, floodLimit: null, turnBased: true },
        players: Array.from({ length: players }, (_, i) => ({
          id: String(i),
          name: ["Ada", "Ben", "Cyd", "Dee", "Eli", "Fay", "Gus", "Hal"][i],
          score: 0,
          claims: 0,
          voids: 0,
          sequence: 0,
          cumulativeMs: 0,
        })),
        cells: map.cells.map(() => ({ revealed: false, owner: null })),
      };
      let turn = 0;
      while (now.cells.filter((c) => c.revealed).length < opened && !now.finished)
        now = move(map, voids, now, turn++ % players);
      geometry = map;
      snapshot = now;
      if (renderer === "board") {
        const metadata = writable<CellMetadataEntry[]>(
          now.cells.map((c) => ({
            isExplored: c.revealed,
            isVoid: c.isVoid ?? false,
            voidNeighborCount: c.count ?? 0,
            isRevealing: false,
          })),
        );
        board = {
          cells: writable<MapCell[]>(map.cells),
          cellMetadata: metadata,
          uiState: { pulses: writable([]) },
          elevationMin: 0,
          elevationMax: 6,
          queueExplorePulse() {},
        };
      } else if (every > 0)
        timer = setInterval(() => {
          if (snapshot && !snapshot.finished)
            snapshot = move(map, voids, snapshot, turn++ % players);
        }, every);
    })().catch((error) => (failure = String(error)));
    Object.assign(window, {
      stage: {
        holdSpeech() {
          holdSpeech = true;
        },
        finishSpeech() {
          holdSpeech = false;
          finishSpeech?.();
          finishSpeech = undefined;
        },
        reset() {
          frames.length = 0;
        },
        read() {
          const sorted = [...frames].sort((a, b) => a - b);
          const total = frames.reduce((sum, ms) => sum + ms, 0);
          return {
            frames: frames.length,
            fps: total ? (frames.length * 1000) / total : 0,
            median: sorted[sorted.length >> 1] ?? 0,
            p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
            worst: sorted.at(-1) ?? 0,
            open: snapshot?.cells.filter((c) => c.revealed).length ?? 0,
            triangles: (geometry?.terrain.cellIndices.length ?? 0) / 3,
            said,
            speaking: !!finishSpeech,
            cancellations,
          };
        },
      },
    });
    return () => clearInterval(timer);
  });
</script>

<div data-theme="winter" class="h-dvh w-full bg-slate-950">
  {#if failure}<p class="p-8 text-white">{failure}</p>{/if}
  {#if geometry && snapshot && renderer === "stage"}
    <MatchStage
      {geometry}
      flat={mapName.startsWith("flat")}
      {snapshot}
      name={(player) => snapshot?.players[player].name ?? ""}
      spoken={(player) => snapshot?.players[player].name ?? ""}
      voice={{
        speak: async (text) => {
          said.push(text);
          if (holdSpeech)
            await new Promise<void>((resolve) => {
              finishSpeech = resolve;
            });
        },
        cancel() {
          cancellations++;
          finishSpeech?.();
          finishSpeech = undefined;
        },
      }}
      {pixels}
      {antialias}
      onframe={frame}
    />
  {:else if geometry && snapshot && board}
    <Canvas
      colorSpace="srgb-linear"
      renderMode="on-demand"
      shadows={false}
      createRenderer={(canvas) => new WebGLRenderer({ canvas, alpha: true, antialias: true })}
    >
      <T.PerspectiveCamera makeDefault fov={50} near={0.1} far={1000} position={[90, 70, 90]} />
      <Board
        gameState={board}
        terrain={geometry.terrain}
        surfaceArea={geometry.surfaceArea}
        interactive={false}
        owners={snapshot.cells.map((c) => c.owner)}
        showZeroCounts={false}
      />
      <Turning onframe={frame} />
    </Canvas>
  {/if}
</div>
