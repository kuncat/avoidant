import { describe, expect, it } from "vitest";
import mapOptions from "$lib/multiplayer/maps.json";
import { FINEST, STAGE_TRIANGLES, stageSubdivisions } from "./budget";

describe("how finely a shared screen draws a map", () => {
  it("draws every multiplayer map at the generator's finest cut", () => {
    for (const [name, options] of Object.entries(mapOptions))
      expect(stageSubdivisions(options.numCells), name).toBe(FINEST);
  });

  it("cuts coarser as maps grow, never past the triangle budget while a coarser cut exists", () => {
    let last = FINEST;
    for (const cells of [320, 500, 1000, 2000, 5000]) {
      const cut = stageSubdivisions(cells);
      expect(cut).toBeLessThanOrEqual(last);
      expect(cut).toBeGreaterThanOrEqual(1);
      if (cut > 1) expect(cells * 6 * cut * cut).toBeLessThanOrEqual(STAGE_TRIANGLES);
      last = cut;
    }
    // The largest map single-player setup allows.
    expect(stageSubdivisions(5000)).toBe(1);
  });
});
