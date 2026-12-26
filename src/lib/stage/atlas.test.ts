import { describe, expect, it } from "vitest";
import { PATTERN_TILE, PATTERN_TILES, patternAtlas } from "./atlas";

describe("territory patterns", () => {
  const atlas = patternAtlas();
  const tile = (owner: number) =>
    Array.from({ length: PATTERN_TILE }, (_, y) =>
      Array.from(
        atlas.data.subarray(
          y * atlas.width + owner * PATTERN_TILE,
          y * atlas.width + (owner + 1) * PATTERN_TILE,
        ),
      ).join(","),
    ).join(";");

  it("leaves ground nobody owns plain", () => {
    expect(new Set(tile(0).split(/[,;]/))).toEqual(new Set(["0"]));
  });

  it("gives each of the eight player slots its own pattern", () => {
    const tiles = Array.from({ length: PATTERN_TILES - 1 }, (_, i) => tile(i + 1));
    expect(new Set(tiles).size).toBe(8);
    for (const drawn of tiles) {
      const values = drawn.split(/[,;]/).map(Number);
      const dark = values.filter((v) => v > 128).length / values.length;
      // Enough marked to read, enough left for the player's color to show.
      expect(dark).toBeGreaterThan(0.08);
      expect(dark).toBeLessThan(0.6);
    }
  });
});
