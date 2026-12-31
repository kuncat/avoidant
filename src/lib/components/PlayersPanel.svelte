<script lang="ts">
  /** The other players in a match, each with Report, Block and, for the host, Remove. A
      remote's arrows move between its buttons and Back closes it. */
  import { tick } from "svelte";
  import { m } from "$lib/paraglide/messages";
  let {
    open = $bindable(false),
    players,
    host = false,
    onremove,
    onreport,
    onblock,
  }: {
    open?: boolean;
    players: { id: string; name: string }[];
    /** Whether this screen may remove players. */
    host?: boolean;
    onremove: (id: string) => void;
    /** Resolves once the report is recorded. */
    onreport: (id: string) => Promise<void>;
    /** Resolves once the block is recorded. */
    onblock: (id: string) => Promise<void>;
  } = $props();
  let dialog: HTMLDialogElement;
  let busy = $state(false);
  let failed = $state("");
  /** Players reported from this panel, by id. */
  let reported = $state<string[]>([]);
  /** Players blocked from this panel, by id. */
  let blocked = $state<string[]>([]);
  $effect(() => {
    if (open && !dialog.open) {
      failed = "";
      dialog.showModal();
    } else if (!open && dialog.open) dialog.close();
  });
  // Nobody left to list: the panel has nothing to show.
  $effect(() => {
    if (!players.length) open = false;
  });
  // A removed player's row goes, and the focus it held with it: a remote needs it back inside.
  $effect(() => {
    void players.length;
    if (!open) return;
    void tick().then(() => {
      if (dialog.open && !(document.activeElement instanceof HTMLButtonElement))
        dialog.querySelector("button")?.focus();
    });
  });
  /** Sends one report or block at a time, and marks the player once it is recorded. */
  async function record(send: (id: string) => Promise<void>, done: string[], id: string) {
    if (busy || done.includes(id)) return;
    busy = true;
    failed = "";
    try {
      await send(id);
      done.push(id);
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
  function keys(event: KeyboardEvent) {
    const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    if (["Escape", "Backspace", "BrowserBack", "GoBack"].includes(event.key)) open = false;
    else if (step) {
      const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[Math.min(buttons.length - 1, Math.max(0, at + step))]?.focus();
    } else return;
    // The screen behind has its own arrow and Back handling.
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<dialog
  bind:this={dialog}
  class="modal"
  aria-label={m.players_title()}
  onclose={() => (open = false)}
  onkeydown={keys}
>
  <div class="modal-box space-y-3 text-slate-700 max-sm:p-4">
    <h2 class="text-lg font-semibold">{m.players_title()}</h2>
    <ul class="space-y-2">
      {#each players as player (player.id)}
        <!-- On a phone the name has its own line, so three buttons fit in any language. -->
        <li class="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
          <span class="min-w-0 flex-1 truncate font-semibold max-sm:basis-full">{player.name}</span>
          <div class="flex shrink-0 gap-2">
            <!-- Never disabled: a remote's focus would fall out of the panel. -->
            <button
              class="btn btn-sm"
              class:opacity-60={reported.includes(player.id)}
              aria-pressed={reported.includes(player.id)}
              onclick={() => record(onreport, reported, player.id)}
              >{reported.includes(player.id) ? m.players_reported() : m.players_report()}</button
            >
            <button
              class="btn btn-sm"
              class:opacity-60={blocked.includes(player.id)}
              aria-pressed={blocked.includes(player.id)}
              onclick={() => record(onblock, blocked, player.id)}
              >{blocked.includes(player.id) ? m.players_blocked() : m.players_block()}</button
            >
            {#if host}
              <button class="btn btn-error btn-sm" onclick={() => onremove(player.id)}
                >{m.players_remove()}</button
              >
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    {#if failed}<p role="alert" class="text-sm">{failed}</p>{/if}
  </div>
  <form method="dialog" class="modal-backdrop">
    <button tabindex="-1" aria-hidden="true"></button>
  </form>
</dialog>
