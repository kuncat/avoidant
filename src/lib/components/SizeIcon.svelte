<script lang="ts">
  /** A mosaic of `divisions` cells a side: more cells for a larger map. */
  let { divisions }: { divisions: number } = $props();
  const point = (x: number, y: number) => [
    (x * 40) / divisions + (x > 0 && x < divisions ? Math.sin(x * 3 + y * 7) * 2 : 0),
    (y * 40) / divisions + (y > 0 && y < divisions ? Math.cos(x * 5 + y * 3) * 2 : 0),
  ];
  const cells = $derived.by(() => {
    const polygons: string[] = [];
    for (let y = 0; y < divisions; y++)
      for (let x = 0; x < divisions; x++) {
        const [a, b, c, d] = [point(x, y), point(x + 1, y), point(x + 1, y + 1), point(x, y + 1)];
        for (const polygon of (x + y) % 3 === 0
          ? [
              [a, b, c],
              [a, c, d],
            ]
          : [[a, b, c, d]])
          polygons.push(polygon.map((p) => p.join(",")).join(" "));
      }
    return polygons;
  });
</script>

<svg
  viewBox="0 0 40 40"
  fill="none"
  stroke="currentColor"
  stroke-width="1"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#each cells as points, i (i)}
    <polygon {points} />
  {/each}
</svg>
