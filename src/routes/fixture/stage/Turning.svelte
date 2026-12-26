<script lang="ts">
  // The phone's board has no camera of its own: turn it at the stage's wide-shot rate.
  import { useTask, useThrelte } from "@threlte/core";

  let { onframe }: { onframe: (elapsed: number) => void } = $props();
  const { camera, invalidate } = useThrelte();
  let last = 0;
  useTask((delta) => {
    const angle = 0.06 * delta;
    const { x, z } = $camera.position;
    $camera.position.x = x * Math.cos(angle) - z * Math.sin(angle);
    $camera.position.z = x * Math.sin(angle) + z * Math.cos(angle);
    $camera.lookAt(0, 0, 0);
    const now = performance.now();
    if (last) onframe(now - last);
    last = now;
    invalidate();
  });
</script>
