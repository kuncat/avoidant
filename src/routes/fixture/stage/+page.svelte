<script lang="ts">
  // A scripted match for measuring the shared screen's picture: empty unless built for it.
  import Fixture from "./Fixture.svelte";
</script>

{#if import.meta.env.VITE_STAGE_FIXTURE}<Fixture />{/if}
