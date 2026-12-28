<script lang="ts">
  let { mode }: { mode: "solo" | "collaborative" | "territory" } = $props();
</script>

<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
  {#if mode === "solo"}<circle cx="20" cy="10" r="5" /><path
      d="M9 34v-8a11 11 0 0 1 22 0v8M15 25l5 5 5-5"
    />
  {:else if mode === "collaborative"}<circle cx="12" cy="10" r="4" /><circle
      cx="28"
      cy="10"
      r="4"
    /><path d="M5 26v-5a7 7 0 0 1 14 0v5M21 26v-5a7 7 0 0 1 14 0v5M12 29h16M20 24v10" />
  {:else}<path
      d="M4 5h15v13H4zM21 5h15v13H21zM4 20h15v15H4zM21 20h15v15H21zM7 14l9-6M24 31l9-7"
    />{/if}
</svg>
