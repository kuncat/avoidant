<script lang="ts">
  /** The New Game form of a screen that hosts without a seat and is worked with a remote:
   * the options the web's form gives a multiplayer host, in the same look, each a control
   * the arrows reach and OK uses. The embedder moves focus; Start carries `data-tv-primary`. */
  import type { Snippet } from "svelte";
  import { slide } from "svelte/transition";
  import { m } from "$lib/paraglide/messages";
  import { getLocale } from "$lib/paraglide/runtime";
  import {
    DEFAULT_CHOICE,
    FLOOD_LIMITS,
    MATCH_MINUTES,
    SHAPES,
    SIZES,
    SIZE_CELLS,
    TURN_SECONDS,
    matchSetup,
    stepped,
    type HostChoice,
  } from "$lib/multiplayer/host-setup";
  import type { MultiplayerSetup } from "$lib/multiplayer/types";
  import MapIcon from "./MapIcon.svelte";
  import ModeIcon from "./ModeIcon.svelte";
  import SizeIcon from "./SizeIcon.svelte";

  let {
    onstart,
    busy = false,
    actions,
    children,
  }: {
    onstart: (setup: MultiplayerSetup) => void;
    /** A game is being created: Start waits. */
    busy?: boolean;
    /** Controls beside Start. */
    actions?: Snippet;
    /** Below the form's buttons, inside the card. */
    children?: Snippet;
  } = $props();

  const choice = $state<HostChoice>({ ...DEFAULT_CHOICE });
  const modes = [
    { id: "collaborative", label: m.mode_collaborative, hint: m.mode_collaborative_hint },
    { id: "territory", label: m.mode_territory, hint: m.mode_territory_hint },
  ] as const;
  const divisions = { small: 2, medium: 3, large: 5 } as const;
  const span = (value: number, unit: "minute" | "hour" | "second") =>
    new Intl.NumberFormat(getLocale(), { style: "unit", unit, unitDisplay: "short" }).format(value);
  const minutes = (value: number) =>
    value % 60 === 0 ? span(value / 60, "hour") : span(value, "minute");
  const seconds = (value: number) =>
    value % 60 === 0 ? span(value / 60, "minute") : span(value, "second");
  /** OK on a remote arrives as Enter, which a checkbox ignores. */
  function okToggles(event: KeyboardEvent) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    (event.currentTarget as HTMLInputElement).click();
  }
</script>

{#snippet toggle(label: string, checked: boolean, set: (value: boolean) => void)}
  <label
    class="label w-full justify-between gap-4 text-left whitespace-normal text-base-content"
    transition:slide={{ duration: 180 }}
  >
    <span>{label}</span>
    <input
      type="checkbox"
      role="switch"
      class="checkbox shrink-0 rounded-sm checkbox-sm checkbox-primary"
      aria-label={label}
      {checked}
      onchange={(event) => set(event.currentTarget.checked)}
      onkeydown={okToggles}
    />
  </label>
{/snippet}
{#snippet stepper(
  label: string,
  shown: string,
  low: boolean,
  high: boolean,
  step: (by: number) => void,
)}
  <div class="flex w-full items-center justify-between gap-4" transition:slide={{ duration: 180 }}>
    <span class="label text-left whitespace-normal text-base-content">{label}</span>
    <div class="join shrink-0" role="group" aria-label={label}>
      <button
        type="button"
        class="btn join-item btn-sm"
        class:opacity-40={low}
        aria-label={m.stepper_decrease({ label })}
        onclick={() => step(-1)}><span aria-hidden="true">−</span></button
      >
      <output
        class="join-item flex w-20 items-center justify-center bg-base-100 text-sm tabular-nums"
        >{shown}</output
      >
      <button
        type="button"
        class="btn join-item btn-sm"
        class:opacity-40={high}
        aria-label={m.stepper_increase({ label })}
        onclick={() => step(1)}><span aria-hidden="true">+</span></button
      >
    </div>
  </div>
{/snippet}

<div
  data-theme="winter"
  class="panel-wrapper panel-wrapper-card remote fixed inset-x-0 z-20 flex justify-center bg-transparent px-3"
>
  <form
    class="panel-shell panel-card w-full max-w-5xl py-4"
    aria-labelledby="host-setup-title"
    onsubmit={(event) => {
      event.preventDefault();
      if (!busy) onstart(matchSetup(choice));
    }}
  >
    <div class="flex items-baseline justify-center gap-3 pb-2">
      <h1 class="panel-title text-3xl font-semibold">Avoidant</h1>
      <h2 id="host-setup-title" class="text-lg text-slate-600">{m.action_new_game()}</h2>
    </div>
    <div class="grid gap-x-6 text-left md:grid-cols-2">
      <div>
        <span class="field-label">{m.field_play_mode()}</span>
        <div class="grid grid-cols-2 gap-2">
          {#each modes as mode (mode.id)}
            <button
              type="button"
              class="btn h-auto min-h-20 flex-col gap-1 py-2 font-normal"
              class:btn-primary={choice.mode === mode.id}
              aria-pressed={choice.mode === mode.id}
              aria-label={mode.label()}
              onclick={() => (choice.mode = mode.id)}
            >
              <span class="preset-icon"><ModeIcon mode={mode.id} /></span>
              <span class="preset-label">{mode.label()}</span>
              <span class="text-xs">{mode.hint()}</span>
            </button>
          {/each}
        </div>
        <fieldset class="mt-3 fieldset min-w-0 rounded-lg border border-secondary px-4 pb-3">
          <legend class="fieldset-legend">{m.label_gameplay_options()}</legend>
          {@render stepper(
            m.field_match_duration(),
            minutes(choice.matchMinutes),
            choice.matchMinutes === MATCH_MINUTES[0],
            choice.matchMinutes === MATCH_MINUTES.at(-1),
            (by) => (choice.matchMinutes = stepped(MATCH_MINUTES, choice.matchMinutes, by)),
          )}
          {#if choice.mode === "territory"}
            {@render toggle(m.field_bordering(), choice.bordering, (on) => (choice.bordering = on))}
            {@render toggle(
              m.field_turn_based(),
              choice.turnBased,
              (on) => (choice.turnBased = on),
            )}
            {#if choice.turnBased}
              {@render toggle(
                m.field_turn_timer(),
                choice.turnTimer,
                (on) => (choice.turnTimer = on),
              )}
              {#if choice.turnTimer}
                {@render stepper(
                  m.field_turn_duration(),
                  seconds(choice.turnSeconds),
                  choice.turnSeconds === TURN_SECONDS[0],
                  choice.turnSeconds === TURN_SECONDS.at(-1),
                  (by) => (choice.turnSeconds = stepped(TURN_SECONDS, choice.turnSeconds, by)),
                )}
              {/if}
            {/if}
          {/if}
          {@render stepper(
            m.field_flood_limit(),
            choice.floodLimit === null ? "∞" : choice.floodLimit.toLocaleString(getLocale()),
            choice.floodLimit === FLOOD_LIMITS[0],
            choice.floodLimit === FLOOD_LIMITS.at(-1),
            (by) => (choice.floodLimit = stepped(FLOOD_LIMITS, choice.floodLimit, by)),
          )}
          {@render toggle(m.field_public_game(), choice.public, (on) => (choice.public = on))}
        </fieldset>
      </div>
      <div>
        <span class="field-label">{m.field_map()}</span>
        <div class="grid grid-cols-4 gap-2">
          {#each SHAPES as kind (kind)}
            <button
              type="button"
              class="btn h-auto min-h-20 min-w-0 flex-col gap-1 px-2 py-2 font-normal"
              class:btn-primary={choice.shape === kind}
              aria-pressed={choice.shape === kind}
              aria-label={m.shape_label({ kind })}
              onclick={() => (choice.shape = kind)}
            >
              <span class="preset-icon"><MapIcon {kind} /></span>
              <span class="text-xs whitespace-normal">{m.shape_label({ kind })}</span>
            </button>
          {/each}
        </div>
        <span class="field-label mt-3">{m.field_map_size()}</span>
        <div class="grid grid-cols-3 gap-2">
          {#each SIZES as size (size)}
            {@const label = {
              small: m.preset_small,
              medium: m.preset_medium,
              large: m.preset_large,
            }[size]()}
            <button
              type="button"
              class="btn h-auto min-h-20 flex-col gap-1 py-2 font-normal"
              class:btn-primary={choice.size === size}
              aria-pressed={choice.size === size}
              aria-label={label}
              onclick={() => (choice.size = size)}
            >
              <span class="preset-icon"><SizeIcon divisions={divisions[size]} /></span>
              <span class="preset-label">{label}</span>
              <span class="preset-count">{m.cells_count({ count: SIZE_CELLS[size] })}</span>
            </button>
          {/each}
        </div>
      </div>
    </div>
    <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
      {@render actions?.()}
      <button class="btn btn-primary" type="submit" data-tv-primary aria-disabled={busy}>
        {#if busy}<span class="spinner"></span>{/if}{m.action_start()}
      </button>
    </div>
    {@render children?.()}
  </form>
</div>
