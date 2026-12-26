import { describe, expect, it } from "vitest";
import {
  CONTEST_HOLD,
  Director,
  MIN_HOLD,
  PLAY_HOLD,
  Rig,
  halfAngle,
  wideDistance,
  type Arena,
  type Shot,
  type Vec3,
} from "./director";
import { match } from "./plays.test";

const length = (v: number[]) => Math.hypot(...v);
const sub = (a: number[], b: number[]) => a.map((x, i) => x - b[i]);
const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);

/** 320 cells spread evenly over a ball of radius 50. */
function ball(count = 320, radius = 50): Arena {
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
/** 20 by 16 cells, 5 apart, on the ground plane. */
function plane(): Arena {
  const cells = [];
  for (let z = 0; z < 16; z++)
    for (let x = 0; x < 20; x++) {
      const at = (dx: number, dz: number) =>
        x + dx >= 0 && x + dx < 20 && z + dz >= 0 && z + dz < 16 ? [(z + dz) * 20 + x + dx] : [];
      cells.push({
        centroid: [(x - 9.5) * 5, 0, (z - 7.5) * 5] as Vec3,
        normal: [0, 1, 0] as Vec3,
        neighbors: [...at(-1, 0), ...at(1, 0), ...at(0, -1), ...at(0, 1)],
      });
    }
  return { flat: true, radius: 62, fov: (50 * Math.PI) / 180, aspect: 16 / 9, cells };
}
/** Where the camera ends up when it has settled on a shot. */
function settle(arena: Arena, shot: Shot, rig = new Rig(arena)) {
  let view = rig.step(0);
  for (let i = 0; i < 600; i++) {
    rig.aim(shot);
    view = rig.step(1 / 30);
  }
  return view;
}
/** Whether `point` is inside the picture of a camera at `position` looking at `target`. */
function inPicture(arena: Arena, view: { position: Vec3; target: Vec3 }, point: Vec3) {
  const forward = sub(view.target, view.position);
  const to = sub(point, view.position);
  const cosine = dot(forward, to) / (length(forward) * length(to));
  return Math.acos(Math.min(1, cosine)) <= halfAngle(arena);
}
/** Cells whose centers lie within `reach` of cell `center`. */
function around(arena: Arena, center: number, reach: number) {
  return arena.cells.flatMap((c, i) =>
    length(sub(c.centroid, arena.cells[center].centroid)) <= reach ? [i] : [],
  );
}

describe("what the camera chooses to show", () => {
  it("opens on the whole map, circling it", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    const shot = director.shot(0);
    expect(shot.kind).toBe("wide");
    expect(shot.orbit).toBeGreaterThan(0);
    const view = settle(arena, shot);
    for (const cell of arena.cells)
      if (dot(cell.normal, sub(view.position, view.target)) > 20)
        expect(inPicture(arena, view, cell.centroid)).toBe(true);
  });

  it("goes to a play, closer than the wide shot, with every opened cell in the picture", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    const cells = around(arena, 100, 14);
    expect(cells.length).toBeGreaterThan(3);
    director.observe([{ kind: "open", player: 0, cells, claimed: cells.length }], match(), 1000);
    const shot = director.shot(1000);
    expect(shot.kind).toBe("play");
    expect(shot.distance).toBeLessThan(wideDistance(arena) * 0.7);
    const view = settle(arena, shot);
    for (const i of cells) expect(inPicture(arena, view, arena.cells[i].centroid)).toBe(true);
  });

  it("stays on a play while further plays land inside the picture", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    director.observe([{ kind: "open", player: 0, cells: [100], claimed: 1 }], match(), 0);
    const first = director.shot(0);
    const neighbor = arena.cells[100].neighbors[0];
    director.observe([{ kind: "open", player: 1, cells: [neighbor], claimed: 1 }], match(), 500);
    expect(director.shot(500)).toBe(first);
    // The later play renewed the hold.
    expect(director.shot(PLAY_HOLD + 100)).toBe(first);
  });

  it("does not leave a fresh shot for an ordinary play elsewhere, then goes to it", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    director.observe([{ kind: "open", player: 0, cells: [10], claimed: 1 }], match(), 0);
    const first = director.shot(0);
    director.observe([{ kind: "open", player: 1, cells: [300], claimed: 1 }], match(), 500);
    expect(director.shot(MIN_HOLD - 1)).toBe(first);
    const second = director.shot(MIN_HOLD);
    expect(second).not.toBe(first);
    expect(length(sub(second.target, arena.cells[300].centroid))).toBeLessThan(1);
  });

  it("leaves at once for a void", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    director.observe([{ kind: "open", player: 0, cells: [10], claimed: 1 }], match(), 0);
    director.observe([{ kind: "void", player: 1, cells: [300] }], match(), 200);
    expect(length(sub(director.shot(200).target, arena.cells[300].centroid))).toBeLessThan(1);
  });

  it("after a quiet spell shows where territories meet, then the whole map", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    const snapshot = match({
      cells: arena.cells.map(() => ({ revealed: false, owner: null })),
    });
    // Two territories touch around cell 200, far from the play at cell 10.
    const a = 200;
    const b = arena.cells[a].neighbors[0];
    snapshot.cells[a] = { revealed: true, count: 1, owner: 0 };
    snapshot.cells[b] = { revealed: true, count: 1, owner: 1 };
    director.observe([{ kind: "open", player: 0, cells: [10], claimed: 1 }], snapshot, 0);
    expect(director.shot(PLAY_HOLD - 1).kind).toBe("play");
    const contest = director.shot(PLAY_HOLD);
    expect(contest.kind).toBe("contest");
    expect(length(sub(contest.target, arena.cells[a].centroid))).toBeLessThan(15);
    expect(director.shot(PLAY_HOLD + CONTEST_HOLD).kind).toBe("wide");
  });

  it("pulls back to the whole map when the match is over", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    const snapshot = match({
      cells: arena.cells.map(() => ({ revealed: true, count: 1, owner: 0 })),
    });
    director.observe(
      [
        { kind: "open", player: 0, cells: [10], claimed: 1 },
        { kind: "finish", winner: 0, score: 9, team: false },
      ],
      snapshot,
      0,
    );
    expect(director.shot(PLAY_HOLD).kind).toBe("wide");
  });

  it("frames a play on a flat map from above", () => {
    const arena = plane();
    const director = new Director(arena, 0);
    const cells = around(arena, 45, 11);
    director.observe([{ kind: "open", player: 0, cells, claimed: 0 }], match(), 0);
    const view = settle(arena, director.shot(0));
    expect(view.position[1]).toBeGreaterThan(10);
    expect(view.up[1]).toBeGreaterThan(0);
    for (const i of cells) expect(inPicture(arena, view, arena.cells[i].centroid)).toBe(true);
  });
});

describe("how the camera moves", () => {
  it("never jumps, never enters the map, and keeps a usable up, even between opposite sides", () => {
    const arena = ball();
    const director = new Director(arena, 0);
    const rig = new Rig(arena);
    director.observe([{ kind: "open", player: 0, cells: [0], claimed: 1 }], match(), 0);
    settle(arena, director.shot(0), rig);
    director.observe([{ kind: "void", player: 1, cells: [319] }], match(), 10);
    const shot = director.shot(10);
    let last = rig.step(0).position;
    let fastest = 0;
    for (let i = 0; i < 300; i++) {
      rig.aim(shot);
      const view = rig.step(1 / 30);
      fastest = Math.max(fastest, length(sub(view.position, last)));
      last = view.position;
      expect(length(view.position)).toBeGreaterThan(50);
      expect(Math.abs(length(view.up) - 1)).toBeLessThan(1e-6);
      expect(Math.abs(dot(view.up, sub(view.position, view.target)))).toBeLessThan(1e-6);
    }
    // Half a turn round a ball of radius 50 at 30 frames a second: under 12 units a frame.
    expect(fastest).toBeLessThan(12);
    expect(length(sub(rig.target, arena.cells[319].centroid))).toBeLessThan(0.5);
  });

  it("keeps circling a held shot slowly", () => {
    const arena = ball();
    const shot = new Director(arena, 0).shot(0);
    const rig = new Rig(arena);
    const before = settle(arena, shot, rig).position;
    rig.aim(shot);
    const moved = length(sub(rig.step(1).position, before));
    expect(moved).toBeGreaterThan(1);
    expect(moved).toBeLessThan(15);
  });
});
