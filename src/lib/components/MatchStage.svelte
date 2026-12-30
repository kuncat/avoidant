<script lang="ts">
  import { m } from "$lib/paraglide/messages";
  import { getLocale } from "$lib/paraglide/runtime";
  import type { MatchSnapshot, Voice } from "$lib/multiplayer/types";
  import { Booth, highlights, type Call } from "$lib/stage/commentary";
  import { Director, type Arena } from "$lib/stage/director";
  import { plays } from "$lib/stage/plays";
  import type { MapData } from "$lib/wasm/avoidant_wasm";
  import StageScene from "./StageScene.svelte";
  import { Canvas } from "@threlte/core";
  import { onMount, untrack } from "svelte";
  import { WebGLRenderer } from "three";

  let {
    geometry,
    flat,
    snapshot,
    name,
    spoken,
    voice,
    pixels,
    antialias,
    onframe,
  }: {
    geometry: MapData;
    flat: boolean;
    snapshot: MatchSnapshot;
    /** A player's name as the caption and the scores show it. */
    name: (player: number) => string;
    /** The same player as the voice says it: short enough to say in passing. */
    spoken: (player: number) => string;
    /** Absent: captions only. */
    voice?: Voice;
    /** The most pixels the picture is rendered at; it is scaled up to the screen from there. */
    pixels: number;
    antialias: boolean;
    onframe?: (elapsed: number) => void;
  } = $props();

  // A new map or a new match in the room mounts a new stage, so these are fixed for its life.
  const map = untrack(() => geometry);
  const arena: Arena = {
    flat: untrack(() => flat),
    radius: map.boundsRadius + 6,
    fov: (50 * Math.PI) / 180,
    aspect: 16 / 9,
    cells: map.cells.map((cell) => ({
      centroid: cell.centroid,
      normal: cell.normal,
      neighbors: cell.neighbors,
    })),
  };
  const director = new Director(arena, performance.now());
  const booth = new Booth();
  let caption = $state("");
  let width = $state(0);
  let height = $state(0);
  let dpr = $derived(
    width && height ? Math.min(window.devicePixelRatio, Math.sqrt(pixels / (width * height))) : 1,
  );

  function words(line: Call): string {
    const number = (value: number) => value.toLocaleString(getLocale());
    switch (line.key) {
      case "commentary_start":
        return m.commentary_start();
      case "commentary_open":
      case "commentary_take":
      case "commentary_sweep":
      case "commentary_clear_lead":
      case "commentary_count":
        return m[line.key]({ name: line.name, count: number(line.count) });
      case "commentary_open_one":
      case "commentary_void":
      case "commentary_pass":
      case "commentary_timeout":
      case "commentary_lead":
        return m[line.key]({ name: line.name });
      case "commentary_level":
      case "commentary_draw":
      case "commentary_complete":
        return m[line.key]({ score: number(line.score) });
      case "commentary_win":
        return m.commentary_win({ name: line.name, score: number(line.score) });
    }
  }

  let seen: MatchSnapshot | undefined;
  $effect(() => {
    const next = snapshot;
    untrack(() => {
      if (seen && next.revision <= seen.revision) return;
      const now = performance.now();
      const found = seen ? plays(seen, next) : [];
      seen = next;
      director.observe(found, next, now);
      const shown = highlights(found, name, map.cells.length);
      const said = highlights(found, spoken, map.cells.length);
      booth.say(
        shown.map((line, index) => ({
          text: words(line.call),
          speech: words(said[index].call),
          priority: line.priority,
          final: line.final,
        })),
        now,
      );
      announce();
    });
  });
  let speaking = false;
  function announce() {
    const line = booth.line(performance.now(), speaking);
    caption = line?.text ?? "";
    if (line?.began && voice) {
      speaking = true;
      void voice.speak(line.speech, getLocale()).finally(() => {
        speaking = false;
      });
    }
  }
  onMount(() => {
    const clock = setInterval(announce, 200);
    return () => {
      clearInterval(clock);
      voice?.cancel();
    };
  });
</script>

<div class="stage" bind:clientWidth={width} bind:clientHeight={height}>
  <Canvas
    colorSpace="srgb-linear"
    renderMode="on-demand"
    shadows={false}
    {dpr}
    createRenderer={(canvas) =>
      new WebGLRenderer({ canvas, alpha: true, antialias, powerPreference: "high-performance" })}
  >
    <StageScene {geometry} {flat} {arena} {director} {snapshot} {onframe} />
  </Canvas>
  {#key caption}
    {#if caption}<p class="caption" aria-live="polite">{caption}</p>{/if}
  {/key}
</div>

<style>
  .stage {
    position: relative;
    width: 100%;
    height: 100%;
  }
  .caption {
    position: absolute;
    left: 50%;
    bottom: 12%;
    max-width: 70%;
    margin: 0;
    padding: 0.35em 0.9em;
    transform: translateX(-50%);
    border-radius: 0.4em;
    background: rgb(8 12 24 / 0.82);
    color: white;
    font-size: clamp(1.1rem, 2.6vw, 2.6rem);
    font-weight: 600;
    line-height: 1.25;
    text-align: center;
    animation: caption-in 180ms ease-out;
  }
  @keyframes caption-in {
    from {
      opacity: 0;
      transform: translate(-50%, 0.4em);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .caption {
      animation: none;
    }
  }
</style>
