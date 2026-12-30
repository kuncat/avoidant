// The cases every native port of the shared screen is held to: what this code makes of each
// input, written to stage-cases.json. A port (kuncat.com/tv/apple) keeps a copy of that file and
// must give the same answers. This test fails when the code and the file disagree; after a
// deliberate change, `STAGE_CASES=write npm test -- stage-cases` writes the file again and the
// ports follow.
import { readFileSync, writeFileSync } from "node:fs";
import { format } from "prettier";
import { describe, expect, it } from "vitest";
import { formatDuration } from "$lib/multiplayer/duration";
import {
  DEFAULT_CHOICE,
  FLOOD_LIMITS,
  MATCH_MINUTES,
  TURN_SECONDS,
  matchSetup,
  stepped,
  type HostChoice,
} from "$lib/multiplayer/host-setup";
import { revealSweep } from "$lib/multiplayer/reveal";
import type { MatchSnapshot } from "$lib/multiplayer/types";
import type { MapCell } from "$lib/wasm/avoidant_wasm";
import { PATTERN_TILE, PATTERN_TILES, patternAtlas } from "./atlas";
import { stageSubdivisions } from "./budget";
import { Booth, call, highlights } from "./commentary";
import { Director, Rig, halfAngle, spacing, wideDistance, type Arena, type Vec3 } from "./director";
import { plays, type Play } from "./plays";
import { after, match } from "./plays.test";
import { spokenNames } from "./spoken-names";

const file = new URL("./stage-cases.json", import.meta.url);
/** Nine decimals: far finer than a picture shows, coarse enough to be the same on every machine. */
const settle = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (_, v) => {
      if (typeof v !== "number") return v;
      if (!Number.isFinite(v)) return v > 0 ? "forever" : "never";
      return Math.round(v * 1e9) / 1e9;
    }),
  );

const length = (v: number[]) => Math.hypot(...v);
const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]);
/** Cells spread evenly over a ball. */
function ball(count: number, radius: number): Arena {
  const points = Array.from({ length: count }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    return [Math.cos(a) * r, y, Math.sin(a) * r] as Vec3;
  });
  return {
    flat: false,
    radius: radius + 6,
    fov: (50 * Math.PI) / 180,
    aspect: 16 / 9,
    cells: points.map((p, i) => ({
      centroid: p.map((x) => x * radius) as Vec3,
      normal: p,
      neighbors: points
        .map((q, j) => [length(sub(p, q)), j])
        .filter(([, j]) => j !== i)
        .sort((a, b) => a[0] - b[0])
        .slice(0, 6)
        .map(([, j]) => j),
    })),
  };
}
/** A grid of cells, 5 apart, on the ground plane. */
function plane(wide: number, deep: number): Arena {
  const cells = [];
  for (let z = 0; z < deep; z++)
    for (let x = 0; x < wide; x++) {
      const at = (dx: number, dz: number) =>
        x + dx >= 0 && x + dx < wide && z + dz >= 0 && z + dz < deep
          ? [(z + dz) * wide + x + dx]
          : [];
      cells.push({
        centroid: [(x - (wide - 1) / 2) * 5, 0, (z - (deep - 1) / 2) * 5] as Vec3,
        normal: [0, 1, 0] as Vec3,
        neighbors: [...at(-1, 0), ...at(1, 0), ...at(0, -1), ...at(0, 1)],
      });
    }
  return { flat: true, radius: 40, fov: (50 * Math.PI) / 180, aspect: 16 / 9, cells };
}
// Settled before use, so this code and a port both work from the numbers in the file.
const arenas = settle({ ball: ball(80, 30), plane: plane(10, 8) }) as Record<string, Arena>;

type Cell = MatchSnapshot["cells"][number];
const open = (owner: number | null, count = 0): Cell => ({ revealed: true, count, owner });
const hole = (owner: number | null): Cell => ({ revealed: true, isVoid: true, owner });
/** A match on an arena: as many cells as it has. */
const on = (arena: Arena, change: Partial<MatchSnapshot> = {}) =>
  match({ cells: arena.cells.map(() => ({ revealed: false, owner: null })), ...change });

function playCases() {
  const start = match();
  const three = match({
    players: [...match().players, { ...match().players[0], id: "c", name: "Cy" }],
  });
  const cases: { name: string; previous: MatchSnapshot; next: MatchSnapshot }[] = [
    { name: "the match starts", previous: match({ started: false }), next: match() },
    {
      name: "nothing before the start",
      previous: match({ started: false }),
      next: match({ started: false, revision: 2 }),
    },
    {
      name: "a lone mover is credited every cell that opened",
      previous: start,
      next: after(start, 1, { score: 3, claims: 3 }, { 0: open(1), 1: open(1), 2: open(null, 2) }),
    },
    {
      name: "one cell opened shows its count",
      previous: start,
      next: after(start, 0, { score: 1, claims: 1 }, { 4: open(0, 3) }),
    },
    {
      name: "a void",
      previous: start,
      next: after(start, 0, { voids: 1 }, { 2: hole(0), 3: open(0, 1) }),
    },
    { name: "a pass", previous: start, next: after(start, 0, {}, {}, { turn: 1 }) },
    {
      name: "the turn moves on with nobody moving: out of time",
      previous: start,
      next: { ...start, revision: 2, turn: 1 },
    },
    {
      name: "two movers in one step are each credited what they own",
      previous: three,
      next: {
        ...after(three, 0, { score: 2, claims: 2 }, { 0: open(0), 1: open(0), 5: open(2, 1) }),
        players: three.players.map((p, i) =>
          i === 0
            ? { ...p, sequence: 1, score: 2, claims: 2 }
            : i === 2
              ? { ...p, sequence: 1, score: 1, claims: 1 }
              : p,
        ),
      },
    },
    {
      name: "a new leader",
      previous: after(start, 0, { score: 2 }, { 0: open(0) }),
      next: after(after(start, 0, { score: 2 }, { 0: open(0) }), 1, { score: 5 }, { 1: open(1) }),
    },
    {
      name: "the scores draw level",
      previous: after(start, 0, { score: 2 }, { 0: open(0) }),
      next: after(after(start, 0, { score: 2 }, { 0: open(0) }), 1, { score: 2 }, { 1: open(1) }),
    },
    {
      name: "a territory match is won",
      previous: after(start, 0, { score: 4 }, { 0: open(0) }),
      next: after(
        after(start, 0, { score: 4 }, { 0: open(0) }),
        1,
        { score: 1 },
        { 1: open(1) },
        {
          finished: true,
        },
      ),
    },
    {
      name: "a territory match ends level",
      previous: start,
      next: { ...start, revision: 2, finished: true },
    },
    {
      name: "a collaborative match ends with the team's score",
      previous: match({ options: { ...start.options, mode: "collaborative" } }),
      next: {
        ...after(
          match({ options: { ...start.options, mode: "collaborative" } }),
          0,
          { score: 7 },
          { 0: open(0) },
        ),
        players: start.players.map((p, i) => ({ ...p, sequence: i ? 0 : 1, score: i ? 2 : 7 })),
        finished: true,
      },
    },
    {
      name: "a new match in the room is not a play",
      previous: match({ finished: true }),
      next: match({ started: false, play: 1, revision: 9 }),
    },
  ];
  return cases.map((item) => ({ ...item, plays: plays(item.previous, item.next) }));
}

function callCases() {
  const names = ["Ada", "Ben", "Cy"];
  const list: { name: string; play: Play; cells: number }[] = [
    {
      name: "revealing cells only claims the selected cell",
      play: { kind: "open", player: 0, cells: [1, 2, 3], claimed: 1 },
      cells: 320,
    },
    { name: "start", play: { kind: "start" }, cells: 160 },
    { name: "void", play: { kind: "void", player: 1, cells: [3] }, cells: 160 },
    { name: "pass", play: { kind: "pass", player: 2 }, cells: 160 },
    { name: "timeout", play: { kind: "timeout", player: 0 }, cells: 160 },
    { name: "lead", play: { kind: "lead", player: 1 }, cells: 160 },
    { name: "level", play: { kind: "level", score: 12 }, cells: 160 },
    { name: "win", play: { kind: "finish", winner: 2, score: 40, team: false }, cells: 160 },
    { name: "draw", play: { kind: "finish", winner: null, score: 20, team: false }, cells: 160 },
    {
      name: "team finish",
      play: { kind: "finish", winner: null, score: 90, team: true },
      cells: 160,
    },
    {
      name: "one cell with a count",
      play: { kind: "open", player: 0, cells: [1], claimed: 1, count: 3 },
      cells: 160,
    },
    {
      name: "one cell with no count",
      play: { kind: "open", player: 0, cells: [1], claimed: 1, count: 0 },
      cells: 160,
    },
    {
      name: "a few cells taken",
      play: { kind: "open", player: 1, cells: [1, 2, 3], claimed: 3 },
      cells: 160,
    },
    {
      name: "a few cells opened, none taken",
      play: { kind: "open", player: 1, cells: [1, 2, 3], claimed: 0 },
      cells: 160,
    },
    {
      name: "a sweep: 4% of the map",
      play: { kind: "open", player: 2, cells: [1, 2, 3, 4, 5, 6, 7], claimed: 7 },
      cells: 160,
    },
    {
      name: "the same seven cells on a larger map are no sweep",
      play: { kind: "open", player: 2, cells: [1, 2, 3, 4, 5, 6, 7], claimed: 7 },
      cells: 320,
    },
  ];
  return list.map((item) => ({ ...item, names, ...call(item.play, (i) => names[i], item.cells) }));
}

function boothCases() {
  type Step = {
    at: number;
    speaking?: boolean;
    say?: { text: string; speech?: string; priority: number; final?: boolean }[];
  };
  const scripts: { name: string; steps: Step[] }[] = [
    {
      name: "a line is held for its reading time, then the screen is clear",
      steps: [
        { at: 0, say: [{ text: "Ada opens a cell.", priority: 1 }] },
        { at: 200 },
        { at: 2199 },
        { at: 2200 },
      ],
    },
    {
      name: "a long line is held longer",
      steps: [
        {
          at: 0,
          say: [
            {
              text: "Bartholomew clears 48 cells in one move.",
              speech: "Bart clears 48 cells in one move.",
              priority: 2,
            },
          ],
        },
        { at: 2700 },
        { at: 2800 },
      ],
    },
    {
      name: "a more important line waits for the current line to finish",
      steps: [
        { at: 0, say: [{ text: "Ada opens a cell.", priority: 1 }] },
        { at: 400, say: [{ text: "Ben passes.", priority: 0 }] },
        { at: 600, say: [{ text: "Cy hits a void.", priority: 4 }] },
        { at: 800 },
        { at: 2800 },
        { at: 3000 },
      ],
    },
    {
      name: "a line that waited too long is dropped; newer equal-priority news replaces older news",
      steps: [
        { at: 0, say: [{ text: "Ada wins with 40 points.", priority: 5 }] },
        { at: 100, say: [{ text: "Ben passes.", priority: 0 }] },
        {
          at: 1000,
          say: [
            { text: "Cy opens a cell.", priority: 1 },
            { text: "Ada opens a cell.", priority: 1 },
          ],
        },
        { at: 2200 },
        { at: 4400 },
        { at: 6600 },
      ],
    },
  ];
  scripts.push({
    name: "playback holds the caption; the result waits without expiring",
    steps: [
      { at: 0, say: [{ text: "First", priority: 1 }] },
      { at: 100, speaking: true, say: [{ text: "Winner", priority: 5, final: true }] },
      { at: 10000, speaking: true },
      { at: 10001, speaking: false },
    ],
  });
  return scripts.map(({ name, steps }) => {
    const booth = new Booth();
    return {
      name,
      steps: steps.map((step) => {
        if (step.say) booth.say(step.say, step.at);
        return { ...step, line: booth.line(step.at, step.speaking) ?? null };
      }),
    };
  });
}

function spokenCases() {
  const numbered = (seat: number) => `Player ${seat}`;
  const lists: { name: string; names: (string | null)[] }[] = [
    { name: "the first word, without digits", names: ["anita82593", "Ben Okri"] },
    { name: "the same word is told apart by closing digits", names: ["anita82593", "anita82513"] },
    { name: "one digit is enough when it differs", names: ["sam41", "sam42", "Sam"] },
    { name: "by seat when digits cannot", names: ["Mo", "mo", "Lee"] },
    { name: "no word of two letters: the seat", names: ["7", null, "x", "অনিতা১২"] },
    { name: "capitals are not spelled out", names: ["ANITA", "McKay", "IBM2000"] },
  ];
  return lists.map((item) => ({
    ...item,
    spoken: spokenNames(
      item.names.map((n) => n ?? undefined),
      numbered,
    ),
  }));
}

function setupCases() {
  const choices: { name: string; choice: HostChoice }[] = [
    { name: "what the form starts with", choice: DEFAULT_CHOICE },
    {
      name: "another shape names its size; collaborative play has no borders or turns",
      choice: {
        ...DEFAULT_CHOICE,
        mode: "collaborative",
        shape: "cube",
        size: "large",
        bordering: true,
      },
    },
    {
      name: "no turn timer, a flood limit, a public game",
      choice: {
        ...DEFAULT_CHOICE,
        shape: "flat",
        size: "small",
        turnTimer: false,
        floodLimit: 8,
        public: true,
        bordering: true,
        matchMinutes: 15,
      },
    },
  ];
  return choices.map((item) => ({ ...item, setup: matchSetup(item.choice) }));
}

function directorCases() {
  type Step = { at: number; previous?: MatchSnapshot; next?: MatchSnapshot };
  const ballArena = arenas.ball;
  const neighbors = (i: number) => [i, ...ballArena.cells[i].neighbors];
  const fill = (cells: number[], owner: number, count = 1) =>
    Object.fromEntries(cells.map((i) => [i, open(owner, count)]));
  const [n0, n1, n2, n3] = ballArena.cells[10].neighbors;
  const b0 = on(ballArena);
  const b1 = after(b0, 0, { score: 4, claims: 4 }, fill([10, n0, n1, n2], 0));
  const b2 = after(b1, 1, { score: 1, claims: 1 }, { [n3]: open(1, 2) });
  const b3 = after(b2, 1, { score: 7, claims: 7 }, fill(neighbors(70), 1));
  const b4 = after(b3, 0, { voids: 1 }, { 40: hole(0) });
  const b5 = { ...b4, revision: b4.revision + 1, finished: true };
  // The same opening on a map with numbers already showing on its far side, beside ground
  // nobody has opened: a place worth looking at when play goes quiet.
  const numbered = Object.fromEntries(neighbors(70).map((i) => [i, open(null, 1)]));
  const c0 = { ...b0, cells: b0.cells.map((cell, i) => numbered[i] ?? cell) };
  const c1 = after(c0, 0, { score: 4, claims: 4 }, fill([10, n0, n1, n2], 0));
  const c2 = after(c1, 1, { score: 1, claims: 1 }, { [n3]: open(1, 2) });
  const planeArena = arenas.plane;
  const p0 = on(planeArena);
  const p1 = after(p0, 0, { score: 2, claims: 2 }, { 0: open(0, 1), 1: open(0, 1) });
  const p2 = after(p1, 1, { score: 2, claims: 2 }, { 2: open(1, 1), 12: open(1, 1) });
  const scripts: { name: string; arena: string; steps: Step[] }[] = [
    {
      name: "the map, then a play, held while play stays in the picture, then a contested place, then the map",
      arena: "ball",
      steps: [
        { at: 0 },
        { at: 1000, previous: c0, next: c1 },
        { at: 3000, previous: c1, next: c2 },
        { at: 8999 },
        { at: 9000 },
        { at: 16999 },
        { at: 17000 },
      ],
    },
    {
      name: "a play elsewhere waits out the least hold; a void does not wait",
      arena: "ball",
      steps: [
        { at: 0, previous: b0, next: b1 },
        { at: 500, previous: b2, next: b3 },
        { at: 2499 },
        { at: 2500 },
        { at: 3000, previous: b3, next: b4 },
        { at: 4000, previous: b4, next: b5 },
        { at: 12000 },
      ],
    },
    {
      name: "a flat map is framed from the side the camera is on",
      arena: "plane",
      steps: [
        { at: 0 },
        { at: 100, previous: p0, next: p1 },
        { at: 7000, previous: p1, next: p2 },
        { at: 14000 },
        { at: 30000 },
      ],
    },
  ];
  return scripts.map(({ name, arena, steps }) => {
    const director = new Director(arenas[arena], 0);
    return {
      name,
      arena,
      steps: steps.map((step) => {
        if (step.previous && step.next)
          director.observe(plays(step.previous, step.next), step.next, step.at);
        const { kind, target, from, distance, orbit } = director.shot(step.at);
        return { ...step, shot: { kind, target, from: from ?? null, distance, orbit } };
      }),
    };
  });
}

function rigCases() {
  const scripts: {
    name: string;
    arena: string;
    moves: { shot: number; dt: number; times: number }[];
  }[] = [
    {
      name: "at rest on the whole map, circling",
      arena: "ball",
      moves: [{ shot: 0, dt: 1 / 60, times: 30 }],
    },
    {
      name: "round the side to a play and back out",
      arena: "ball",
      moves: [
        { shot: 1, dt: 1 / 60, times: 20 },
        { shot: 1, dt: 0.1, times: 30 },
        { shot: 0, dt: 1 / 30, times: 45 },
      ],
    },
    {
      name: "a flat map keeps its tilt",
      arena: "plane",
      moves: [
        { shot: 1, dt: 1 / 60, times: 40 },
        { shot: 0, dt: 1 / 60, times: 40 },
      ],
    },
  ];
  return scripts.map(({ name, arena, moves }) => {
    const shots = [
      {
        kind: "wide" as const,
        target: [0, 0, 0] as Vec3,
        distance: wideDistance(arenas[arena]),
        orbit: 0.06,
      },
      arena === "ball"
        ? {
            kind: "play" as const,
            target: [0, 18, -24] as Vec3,
            // Round the side, not straight through: a camera sent to the exact far side has no
            // shortest way there, and which way it goes turns on the last bit of a number.
            from: [0, 0.6, -0.8] as Vec3,
            distance: 30,
            orbit: 0.02,
          }
        : { kind: "play" as const, target: [15, 0, -10] as Vec3, distance: 25, orbit: 0.02 },
    ];
    const rig = new Rig(arenas[arena]);
    return {
      name,
      arena,
      shots,
      moves: moves.map((move) => {
        let pose = rig.step(0);
        for (let i = 0; i < move.times; i++) {
          rig.aim(shots[move.shot]);
          pose = rig.step(move.dt);
        }
        return { ...move, pose, from: rig.from, distance: rig.distance };
      }),
    };
  });
}

function patternCase() {
  const atlas = patternAtlas();
  const picks = [0, 1, 2, 3, 4, 5, 6, 7, 8].flatMap((owner) =>
    [
      [0, 0],
      [5, 3],
      [11, 11],
      [17, 6],
      [23, 23],
    ].map(([x, y]) => ({
      owner,
      x,
      y,
      value: atlas.data[y * atlas.width + owner * PATTERN_TILE + x],
    })),
  );
  return {
    tile: PATTERN_TILE,
    tiles: PATTERN_TILES,
    width: atlas.width,
    height: atlas.height,
    sum: atlas.data.reduce((sum, value) => sum + value, 0),
    picks,
  };
}

function sweepCases() {
  const cell = (x: number, z: number): Pick<MapCell, "centroid" | "vertices"> => ({
    centroid: [x, 0, z],
    vertices: [
      [x - 1, 0, z - 1],
      [x + 1, 0, z - 1],
      [x + 1, 0.5, z + 1],
      [x - 1, 0, z + 1],
    ],
  });
  const cells = [cell(0, 0), cell(2, 0), cell(4, 0), cell(40, 30), cell(0, 2)];
  return [
    { name: "one cell", opened: [0], origin: 0 },
    { name: "a few cells around the one that was pressed", opened: [0, 1, 2, 4], origin: 1 },
    { name: "a far cell sets the reach and the time", opened: [0, 3], origin: 0 },
  ].map((item) => {
    const sweep = revealSweep(cells as MapCell[], item.opened, item.origin);
    return { ...item, cells, ...sweep, position: [...sweep.position] };
  });
}

function build() {
  return settle({
    plays: playCases(),
    calls: callCases(),
    highlights: playCases().map((item) => ({
      name: item.name,
      plays: item.plays,
      names: item.next.players.map((player) => player.name ?? "Player"),
      cells: item.next.cells.length,
      calls: highlights(
        item.plays,
        (i) => item.next.players[i].name ?? "Player",
        item.next.cells.length,
      ),
    })),
    booth: boothCases(),
    spoken: spokenCases(),
    setups: setupCases(),
    steps: {
      matchMinutes: MATCH_MINUTES,
      turnSeconds: TURN_SECONDS,
      floodLimits: FLOOD_LIMITS,
      cases: [
        { values: "matchMinutes", value: 60, by: 1, result: stepped(MATCH_MINUTES, 60, 1) },
        { values: "matchMinutes", value: 5, by: -1, result: stepped(MATCH_MINUTES, 5, -1) },
        { values: "matchMinutes", value: 1440, by: 1, result: stepped(MATCH_MINUTES, 1440, 1) },
        { values: "turnSeconds", value: 5, by: -1, result: stepped(TURN_SECONDS, 5, -1) },
        { values: "floodLimits", value: null, by: 1, result: stepped(FLOOD_LIMITS, null, 1) },
        { values: "floodLimits", value: 0, by: -1, result: stepped(FLOOD_LIMITS, 0, -1) },
      ],
    },
    subdivisions: [1, 80, 160, 320, 416, 417, 1666, 1667, 5000].map((cells) => ({
      cells,
      cut: stageSubdivisions(cells),
    })),
    arenas,
    framing: Object.entries(arenas).map(([arena, value]) => ({
      arena,
      halfAngle: halfAngle(value),
      spacing: spacing(value),
      wideDistance: wideDistance(value),
    })),
    director: directorCases(),
    rig: rigCases(),
    patterns: patternCase(),
    sweeps: sweepCases(),
    durations: [0, 999, 61_000, 3_599_000, 86_400_000, -5].map((ms) => ({
      ms,
      text: formatDuration(ms, "en"),
    })),
  });
}

describe("the cases the native ports share", () => {
  it("are what this code does", async () => {
    const built = build();
    if (process.env.STAGE_CASES === "write")
      writeFileSync(file, await format(JSON.stringify(built), { parser: "json", printWidth: 100 }));
    expect(built).toEqual(JSON.parse(readFileSync(file, "utf8")));
  });
});
