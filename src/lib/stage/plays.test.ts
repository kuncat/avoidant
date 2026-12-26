import { describe, expect, it } from "vitest";
import type { MatchSnapshot } from "$lib/multiplayer/types";
import { plays } from "./plays";

type Cell = MatchSnapshot["cells"][number];
const hidden: Cell = { revealed: false, owner: null };

export function match(change: Partial<MatchSnapshot> = {}): MatchSnapshot {
  return {
    version: 1,
    revision: 1,
    started: true,
    finished: false,
    turn: 0,
    turnDeadline: 0,
    deadline: 0,
    startedAt: 0,
    finishedAt: null,
    hosted: true,
    play: 0,
    options: { mode: "territory", bordering: false, floodLimit: null, turnBased: true },
    players: [
      { id: "a", name: "Ada", score: 0, claims: 0, voids: 0, sequence: 0, cumulativeMs: 0 },
      { id: "b", name: "Ben", score: 0, claims: 0, voids: 0, sequence: 0, cumulativeMs: 0 },
    ],
    cells: Array.from({ length: 6 }, () => ({ ...hidden })),
    ...change,
  };
}
/** `before` with one player's counters moved on and some cells replaced. */
export function after(
  before: MatchSnapshot,
  player: number,
  counters: Partial<MatchSnapshot["players"][number]>,
  cells: Record<number, Cell> = {},
  change: Partial<MatchSnapshot> = {},
): MatchSnapshot {
  return {
    ...before,
    revision: before.revision + 1,
    players: before.players.map((p, i) =>
      i === player ? { ...p, sequence: p.sequence + 1, ...counters } : p,
    ),
    cells: before.cells.map((c, i) => cells[i] ?? c),
    ...change,
  };
}

describe("plays between two snapshots", () => {
  it("calls the start of a match", () => {
    expect(plays(match({ started: false }), match())).toEqual([{ kind: "start" }]);
  });

  it("credits the cells that opened to the player whose move it was", () => {
    const before = match();
    const next = after(
      before,
      1,
      { score: 3, claims: 3 },
      {
        2: { revealed: true, count: 0, owner: 1 },
        3: { revealed: true, count: 1, owner: 1 },
        4: { revealed: true, count: 2, owner: 1 },
      },
      { turn: 0 },
    );
    expect(plays(before, next)).toEqual([
      { kind: "open", player: 1, cells: [2, 3, 4], claimed: 3 },
      { kind: "lead", player: 1 },
    ]);
  });

  it("carries the count of a single opened cell", () => {
    const before = match({ options: { ...match().options, mode: "collaborative" } });
    const next = after(before, 0, { score: 1 }, { 5: { revealed: true, count: 3, owner: null } });
    expect(plays(before, next)).toEqual([
      { kind: "open", player: 0, cells: [5], claimed: 0, count: 3 },
    ]);
  });

  it("calls a void by the player's void counter, at the void's cell", () => {
    const before = match();
    const next = after(
      before,
      0,
      { voids: 1 },
      { 1: { revealed: true, isVoid: true, owner: null } },
    );
    expect(plays(before, next)).toEqual([{ kind: "void", player: 0, cells: [1] }]);
  });

  it("calls a pass when a move opened nothing", () => {
    const before = match();
    expect(plays(before, after(before, 0, {}, {}, { turn: 1 }))).toEqual([
      { kind: "pass", player: 0 },
    ]);
  });

  it("calls a turn that moved on without a move", () => {
    const before = match();
    expect(plays(before, { ...before, revision: 2, turn: 1 })).toEqual([
      { kind: "timeout", player: 0 },
    ]);
  });

  it("calls scores drawing level, and not a lead that did not change hands", () => {
    const ahead = after(match(), 0, { score: 2 }, { 0: { revealed: true, count: 1, owner: 0 } });
    const further = after(ahead, 0, { score: 3 }, { 1: { revealed: true, count: 1, owner: 0 } });
    expect(plays(ahead, further).map((p) => p.kind)).toEqual(["open"]);
    const level = after(further, 1, { score: 3 }, { 2: { revealed: true, count: 1, owner: 1 } });
    expect(plays(further, level).at(-1)).toEqual({ kind: "level", score: 3 });
  });

  it("ends with the winner, or with nobody when the best score is shared", () => {
    const ahead = after(match(), 0, { score: 2 }, { 0: { revealed: true, count: 1, owner: 0 } });
    expect(plays(ahead, { ...ahead, revision: 9, finished: true })).toEqual([
      { kind: "finish", winner: 0, score: 2, team: false },
    ]);
    const drawn = match();
    expect(plays(drawn, { ...drawn, revision: 9, finished: true })).toEqual([
      { kind: "finish", winner: null, score: 0, team: false },
    ]);
  });

  it("ends a team's session with the team's score", () => {
    const before = match({ options: { ...match().options, mode: "collaborative" } });
    const played = after(before, 0, { score: 4 });
    const done = after(played, 1, { score: 3 }, {}, { finished: true });
    expect(plays(played, done).at(-1)).toEqual({
      kind: "finish",
      winner: null,
      score: 7,
      team: true,
    });
  });

  it("says nothing across a return to the lobby", () => {
    const before = match({ finished: true });
    expect(plays(before, match({ started: false, play: 1 }))).toEqual([]);
  });
});
