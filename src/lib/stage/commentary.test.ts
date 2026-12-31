import { describe, expect, it } from "vitest";
import { commentaryAllowed } from "../../../server/src/speech";
import { Booth, MIN_READ, STALE, call, highlights } from "./commentary";

const name = (player: number) => ["Ada", "Ben"][player];

describe("what the commentator says", () => {
  it("names the count a single cell shows, and says less about a bare cell", () => {
    expect(
      call({ kind: "open", player: 1, cells: [4], claimed: 1, count: 3 }, name, 320).call,
    ).toEqual({ key: "commentary_count", name: "Ben", count: 3 });
    expect(
      call({ kind: "open", player: 1, cells: [4], claimed: 1, count: 0 }, name, 320).call,
    ).toEqual({ key: "commentary_open_one", name: "Ben" });
  });

  it("tells taking territory from opening ground, and a sweep from both", () => {
    const cells = [1, 2, 3];
    expect(call({ kind: "open", player: 0, cells, claimed: 3 }, name, 320).call).toEqual({
      key: "commentary_take",
      name: "Ada",
      count: 3,
    });
    expect(call({ kind: "open", player: 0, cells, claimed: 0 }, name, 320).call).toEqual({
      key: "commentary_open",
      name: "Ada",
      count: 3,
    });
    const sweep = call({ kind: "open", player: 0, cells, claimed: 3 }, name, 60);
    expect(sweep.call).toEqual({ key: "commentary_sweep", name: "Ada", count: 3 });
    expect(sweep.priority).toBeGreaterThan(
      call({ kind: "open", player: 0, cells, claimed: 3 }, name, 320).priority,
    );
  });

  it("ranks the end above a void, a void above a lead, a lead above a move, a move above a pass", () => {
    const priorities = [
      call({ kind: "finish", winner: 0, score: 9, team: false }, name, 320),
      call({ kind: "void", player: 0, cells: [1] }, name, 320),
      call({ kind: "lead", player: 0 }, name, 320),
      call({ kind: "open", player: 0, cells: [1, 2], claimed: 2 }, name, 320),
      call({ kind: "pass", player: 0 }, name, 320),
    ].map((line) => line.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => b - a));
    expect(new Set(priorities).size).toBe(priorities.length);
  });

  it("ends with the winner and the score, or a draw", () => {
    expect(call({ kind: "finish", winner: 1, score: 12, team: false }, name, 320).call).toEqual({
      key: "commentary_win",
      name: "Ben",
      score: 12,
    });
    expect(call({ kind: "finish", winner: null, score: 7, team: false }, name, 320).call).toEqual({
      key: "commentary_draw",
      score: 7,
    });
    expect(call({ kind: "finish", winner: null, score: 7, team: true }, name, 320).call).toEqual({
      key: "commentary_complete",
      score: 7,
    });
  });
});

describe("one line at a time", () => {
  it("starts a line once, holds it long enough to read, then clears", () => {
    const booth = new Booth();
    booth.say([{ text: "Ada passes.", priority: 0 }], 0);
    expect(booth.line(0)).toMatchObject({ text: "Ada passes.", began: true });
    expect(booth.line(MIN_READ - 1)).toMatchObject({ text: "Ada passes.", began: false });
    expect(booth.line(MIN_READ)).toBeUndefined();
  });

  it("holds a long line longer", () => {
    const booth = new Booth();
    const text = "Bartholomew clears forty-one cells in one move and takes the lead.";
    booth.say([{ text, priority: 1 }], 0);
    booth.line(0);
    expect(booth.line(MIN_READ + 500)?.text).toBe(text);
  });

  it("lets a line finish before an equal one, most important first", () => {
    const booth = new Booth();
    booth.say([{ text: "first", priority: 1 }], 0);
    booth.line(0);
    booth.say(
      [
        { text: "minor", priority: 0 },
        { text: "major", priority: 1 },
      ],
      100,
    );
    expect(booth.line(200)?.text).toBe("first");
    expect(booth.line(MIN_READ)).toMatchObject({ text: "major", began: true });
  });

  it("never interrupts for a more important play", () => {
    const booth = new Booth();
    booth.say([{ text: "Ada opens 3 cells.", priority: 1 }], 0);
    booth.line(0);
    booth.say([{ text: "Ben hits a void.", priority: 4 }], 300);
    expect(booth.line(300)).toMatchObject({ text: "Ada opens 3 cells.", began: false });
    expect(booth.line(MIN_READ)).toMatchObject({ text: "Ben hits a void.", began: true });
  });

  it("drops a line that waited until it was old news", () => {
    const booth = new Booth();
    booth.say([{ text: "x".repeat(100), priority: 1 }], 0);
    booth.line(0);
    booth.say([{ text: "late", priority: 1 }], 10);
    expect(booth.line(STALE + 10)?.text).not.toBe("late");
    expect(booth.line(100 * 70)).toBeUndefined();
  });

  it("reads a line's own speech where it has one, and the caption where it has none", () => {
    const booth = new Booth();
    booth.say([{ text: "anita82593 passes.", speech: "anita passes.", priority: 0 }], 0);
    expect(booth.line(0)).toEqual({
      text: "anita82593 passes.",
      speech: "anita passes.",
      began: true,
    });
    booth.clear();
    booth.say([{ text: "We're under way.", priority: 2 }], 0);
    expect(booth.line(0)?.speech).toBe("We're under way.");
  });
});

describe("sports commentary", () => {
  it("skips routine single-cell clues and passes", () => {
    expect(
      highlights(
        [
          { kind: "open", player: 0, cells: [1], claimed: 1, count: 3 },
          { kind: "pass", player: 1 },
        ],
        name,
        320,
      ),
    ).toEqual([]);
  });
  it("connects a lead-taking clear to the player and move", () => {
    expect(
      highlights(
        [
          { kind: "open", player: 0, cells: [1, 2, 3], claimed: 3 },
          { kind: "lead", player: 0 },
        ],
        name,
        320,
      ),
    ).toEqual([{ call: { key: "commentary_clear_lead", name: "Ada", count: 3 }, priority: 3 }]);
  });
  it("calls only the result on the final move", () => {
    expect(
      highlights(
        [
          { kind: "void", player: 0, cells: [1] },
          { kind: "finish", winner: 1, score: 12, team: false },
        ],
        name,
        320,
      ),
    ).toEqual([
      { ...call({ kind: "finish", winner: 1, score: 12, team: false }, name, 320), final: true },
    ]);
  });
  it("holds the caption through fetching and playback and preserves the result", () => {
    const booth = new Booth();
    booth.say([{ text: "First", priority: 1 }], 0);
    booth.line(0);
    booth.say([{ text: "Winner", priority: 5, final: true }], 100);
    expect(booth.line(10000, true)).toMatchObject({ text: "First", began: false });
    expect(booth.line(10001, false)).toMatchObject({ text: "Winner", began: true });
  });
  it("replaces an outdated pending lead with the current lead", () => {
    const booth = new Booth();
    booth.say([{ text: "First", priority: 4 }], 0);
    booth.line(0);
    booth.say([{ text: "Ada leads", priority: 3 }], 100);
    booth.say([{ text: "Ben leads", priority: 3 }], 200);
    expect(booth.line(MIN_READ)?.text).toBe("Ben leads");
  });
});

it("does not call revealed cells claimed territory", () => {
  expect(call({ kind: "open", player: 0, cells: [1, 2, 3], claimed: 1 }, name, 320).call).toEqual({
    key: "commentary_open",
    name: "Ada",
    count: 3,
  });
});

it("allows a negative team result without allowing negative cell counts or invented totals", () => {
  const players = [
    { name: "Ada", score: -4 },
    { name: "Ben", score: -1 },
  ];
  expect(
    commentaryAllowed({ text: "Team finishes with -5 points.", locale: "en" }, players, 320, true),
  ).toBe(true);
  expect(
    commentaryAllowed({ text: "দলের মোট -৫ পয়েন্ট।", locale: "bn" }, players, 320, true),
  ).toBe(true);
  expect(
    commentaryAllowed({ text: "Ada opens -5 cells.", locale: "en" }, players, 320, false),
  ).toBe(false);
  expect(
    commentaryAllowed(
      { text: "Team finishes with -999 points.", locale: "en" },
      players,
      320,
      true,
    ),
  ).toBe(false);
});

it("allows a finished match its result and no other line", () => {
  const players = [
    { name: "Ada", score: 3 },
    { name: "Ben", score: 1 },
  ];
  const allowed = (text: string, finished: boolean) =>
    commentaryAllowed({ text, locale: "en" }, players, 320, finished);
  for (const text of ["Ada wins with 3 points.", "Tie for first: 3 points."])
    expect(allowed(text, true), text).toBe(true);
  for (const text of ["Ada passes.", "Game on.", "Ada opens 3 cells.", "Ada takes the lead."]) {
    expect(allowed(text, false), text).toBe(true);
    expect(allowed(text, true), text).toBe(false);
  }
});
