import { describe, expect, it } from "vitest";
import maps from "./maps.json";
import {
  DEFAULT_CHOICE,
  FLOOD_LIMITS,
  MATCH_MINUTES,
  SHAPES,
  SIZES,
  TURN_SECONDS,
  matchSetup,
  stepped,
} from "./host-setup";

describe("the options a host chooses", () => {
  it("starts from the web form's defaults", () => {
    expect(matchSetup(DEFAULT_CHOICE)).toEqual({
      public: false,
      mode: "territory",
      map: "medium",
      bordering: false,
      turnBased: true,
      floodLimit: null,
      matchMinutes: 60,
      turnSeconds: 5,
    });
  });

  it("names a catalog map for every shape and size", () => {
    expect(SHAPES).toHaveLength(8);
    expect(SIZES).toEqual(["small", "medium", "large"]);
    for (const shape of SHAPES)
      for (const size of SIZES) {
        const { map } = matchSetup({ ...DEFAULT_CHOICE, shape, size });
        expect(Object.keys(maps), `${shape} ${size}`).toContain(map);
        expect((maps as Record<string, { shape: { kind: string } }>)[map].shape.kind).toBe(shape);
      }
  });

  it("sends territory's rules only for territory", () => {
    const chosen = { ...DEFAULT_CHOICE, bordering: true, turnBased: true };
    expect(matchSetup({ ...chosen, mode: "territory" })).toMatchObject({
      bordering: true,
      turnBased: true,
    });
    expect(matchSetup({ ...chosen, mode: "collaborative" })).toMatchObject({
      bordering: false,
      turnBased: false,
    });
  });

  it("sends no turn timer when it is off", () => {
    expect(matchSetup({ ...DEFAULT_CHOICE, turnTimer: false }).turnSeconds).toBeNull();
    expect(matchSetup({ ...DEFAULT_CHOICE, turnSeconds: 30 }).turnSeconds).toBe(30);
  });

  it("carries the flood limit, the match length and whether the game is public", () => {
    expect(
      matchSetup({ ...DEFAULT_CHOICE, floodLimit: 3, matchMinutes: 15, public: true }),
    ).toMatchObject({ floodLimit: 3, matchMinutes: 15, public: true });
  });
});

describe("the values a remote steps through", () => {
  it("rise, hold the web form's defaults and stay within what the server accepts", () => {
    for (const [values, low, high, usual] of [
      [MATCH_MINUTES, 1, 1440, 60],
      [TURN_SECONDS, 1, 86400, 5],
    ] as const) {
      expect([...values].sort((a, b) => a - b)).toEqual([...values]);
      expect(values[0]).toBeGreaterThanOrEqual(low);
      expect(values.at(-1)).toBeLessThanOrEqual(high);
      expect(values).toContain(usual);
    }
    // No limit comes first, as the form's default; then cell counts the server accepts.
    expect(FLOOD_LIMITS[0]).toBeNull();
    const counted = FLOOD_LIMITS.slice(1) as number[];
    expect([...counted].sort((a, b) => a - b)).toEqual(counted);
    expect(counted[0]).toBe(0);
    expect(counted.at(-1)).toBeLessThanOrEqual(4096);
  });

  it("step to the next value and stop at each end", () => {
    expect(stepped(MATCH_MINUTES, 60, 1)).toBe(MATCH_MINUTES[MATCH_MINUTES.indexOf(60) + 1]);
    expect(stepped(MATCH_MINUTES, MATCH_MINUTES[0], -1)).toBe(MATCH_MINUTES[0]);
    expect(stepped(MATCH_MINUTES, MATCH_MINUTES.at(-1)!, 1)).toBe(MATCH_MINUTES.at(-1));
    expect(stepped(FLOOD_LIMITS, null, 1)).toBe(0);
    expect(stepped(FLOOD_LIMITS, 0, -1)).toBeNull();
  });
});
