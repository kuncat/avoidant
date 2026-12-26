import type { MatchSnapshot } from "$lib/multiplayer/types";
import type { Play } from "./plays";

export type Vec3 = [number, number, number];

/** The map as a camera operator sees it. */
export interface Arena {
  flat: boolean;
  /** Distance from the origin that holds the whole map, hills included. */
  radius: number;
  /** Vertical field of view in radians. */
  fov: number;
  /** Width over height of the picture. */
  aspect: number;
  cells: { centroid: Vec3; normal: Vec3; neighbors: number[] }[];
}

/** The camera sits `distance` along `from` away from `target` and looks at it. */
export interface Pose {
  target: Vec3;
  from: Vec3;
  distance: number;
}
export interface Shot {
  kind: "wide" | "play" | "contest";
  target: Vec3;
  /** Unit direction from the target to the camera. Absent: stay on the side the camera is on. */
  from?: Vec3;
  distance: number;
  /** Radians a second the camera circles its target. */
  orbit: number;
}

// Presentation values. Times are in milliseconds, lengths in cell spacings.
/** A shot is not left for an equal or lesser play before this long. */
export const MIN_HOLD = 2500;
/** A play is held this long after the last play inside it. */
export const PLAY_HOLD = 6000;
/** A place of contention is held this long before the camera pulls back. */
export const CONTEST_HOLD = 8000;
/** Opening at least this share of the map outranks an ordinary play. */
export const BIG_SWEEP = 0.04;
/** The least a play shot shows around its center. */
const MIN_SPAN = 2.5;
/** Room kept around the cells a shot is about. */
const CONTEXT = 1;
/** How far inside the picture's edge the framed span ends. */
const MARGIN = 1.15;
const ORBIT = { wide: 0.06, play: 0.02, contest: 0.03 };
/** A flat map is viewed from this far above its plane, in radians. */
const FLAT_TILT = 0.95;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
function unit(a: Vec3, otherwise: Vec3): Vec3 {
  const l = length(a);
  return l > 1e-9 ? scale(a, 1 / l) : otherwise;
}
/** Rotate `v` about the unit `axis`. */
function turn(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return add(add(scale(v, c), scale(cross(axis, v), s)), scale(axis, dot(axis, v) * (1 - c)));
}

/** The narrower of the picture's two half angles. */
export function halfAngle(arena: Arena): number {
  const vertical = arena.fov / 2;
  return Math.min(vertical, Math.atan(Math.tan(vertical) * arena.aspect));
}
/** The typical distance between the centers of neighboring cells. */
export function spacing(arena: Arena): number {
  const lengths: number[] = [];
  arena.cells.forEach((cell, i) => {
    for (const n of cell.neighbors)
      if (n > i) lengths.push(length(sub(cell.centroid, arena.cells[n].centroid)));
  });
  lengths.sort((a, b) => a - b);
  return lengths[lengths.length >> 1] ?? arena.radius;
}
/** The distance that shows the whole map. */
export function wideDistance(arena: Arena): number {
  const half = halfAngle(arena);
  return (arena.radius * MARGIN) / (arena.flat ? Math.tan(half) : Math.sin(half));
}

/** Chooses what the camera shows: the latest play, then a place of contention, then the map. */
export class Director {
  private current: Shot & { priority: number; minUntil: number; until: number; span: number };
  private pending?: { cells: number[]; priority: number };
  private snapshot?: MatchSnapshot;
  private readonly gap: number;
  private readonly wide: number;
  private finished = false;

  constructor(
    private readonly arena: Arena,
    now: number,
  ) {
    this.gap = spacing(arena);
    this.wide = wideDistance(arena);
    this.current = this.wideShot(now);
  }

  private wideShot(now: number) {
    return {
      kind: "wide" as const,
      target: [0, 0, 0] as Vec3,
      distance: this.wide,
      orbit: ORBIT.wide,
      priority: 0,
      minUntil: now,
      until: Infinity,
      span: this.arena.radius,
    };
  }

  /** A shot that holds every one of `cells`, with room around them. */
  private frame(cells: number[], kind: "play" | "contest", priority: number, now: number) {
    const arena = this.arena;
    const target = scale(
      cells.reduce<Vec3>((sum, i) => add(sum, arena.cells[i].centroid), [0, 0, 0]),
      1 / cells.length,
    );
    const outward = unit(
      cells.reduce<Vec3>((sum, i) => add(sum, arena.cells[i].normal), [0, 0, 0]),
      unit(target, [0, 1, 0]),
    );
    const reach = Math.max(...cells.map((i) => length(sub(arena.cells[i].centroid, target))));
    const span = Math.max(reach + CONTEXT * this.gap, MIN_SPAN * this.gap);
    return {
      kind,
      target,
      ...(arena.flat ? {} : { from: outward }),
      distance: Math.min(this.wide, (span * MARGIN) / Math.tan(halfAngle(arena))),
      orbit: ORBIT[kind],
      priority,
      minUntil: now + MIN_HOLD,
      until: now + (kind === "play" ? PLAY_HOLD : CONTEST_HOLD),
      span,
    };
  }

  /** Take in what a new snapshot brought. */
  observe(found: Play[], snapshot: MatchSnapshot, now: number) {
    this.snapshot = snapshot;
    for (const play of found) {
      if (play.kind === "start") {
        this.finished = false;
        this.pending = undefined;
        this.current = this.wideShot(now);
      } else if (play.kind === "finish") this.finished = true;
      else if (play.kind === "open" || play.kind === "void") {
        const priority =
          play.kind === "void"
            ? 3
            : play.cells.length >= BIG_SWEEP * this.arena.cells.length
              ? 2
              : 1;
        this.offer(play.cells, priority, now);
      }
    }
  }

  private offer(cells: number[], priority: number, now: number) {
    const current = this.current;
    if (current.kind === "play") {
      const far = Math.max(
        ...cells.map((i) => length(sub(this.arena.cells[i].centroid, current.target))),
      );
      // Play inside the picture keeps the picture.
      if (far + CONTEXT * this.gap <= current.span) {
        current.until = now + PLAY_HOLD;
        current.priority = Math.max(current.priority, priority);
        return;
      }
    }
    if (now >= current.minUntil || priority > current.priority) {
      this.current = this.frame(cells, "play", priority, now);
      this.pending = undefined;
    } else if (!this.pending || priority >= this.pending.priority)
      this.pending = { cells, priority };
  }

  /** The center of the most contested stretch of the map that is not already in the picture. */
  private contest(): number[] | undefined {
    const snapshot = this.snapshot;
    if (!snapshot || this.finished) return undefined;
    const cells = this.arena.cells;
    const heat = cells.map((cell, i) => {
      const own = snapshot.cells[i];
      if (!own?.revealed || own.isVoid) return 0;
      let score = 0;
      for (const n of cell.neighbors) {
        const other = snapshot.cells[n];
        // Rival territories touching, and numbers beside ground nobody has opened.
        if (own.owner !== null && other.owner !== null && other.owner !== own.owner) score += 2;
        if (!other.revealed && (own.count ?? 0) > 0) score += 1;
      }
      return score;
    });
    let best = -1;
    let bestScore = 0;
    cells.forEach((cell, i) => {
      if (length(sub(cell.centroid, this.current.target)) < this.current.span) return;
      const score = heat[i] + cell.neighbors.reduce((sum, n) => sum + heat[n], 0);
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    });
    return best < 0 ? undefined : [best, ...cells[best].neighbors];
  }

  /** The shot to hold at `now`. */
  shot(now: number): Shot {
    if (this.pending && now >= this.current.minUntil) {
      this.current = this.frame(this.pending.cells, "play", this.pending.priority, now);
      this.pending = undefined;
    }
    if (now >= this.current.until) {
      const place = this.current.kind === "play" ? this.contest() : undefined;
      this.current = place ? this.frame(place, "contest", 0, now) : this.wideShot(now);
    }
    return this.current;
  }
}

/** Unity's critically damped follow: no overshoot, velocity carried between steps. */
function damp(current: number, goal: number, velocity: number, time: number, dt: number) {
  const omega = 2 / time;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - goal;
  const temp = (velocity + omega * change) * dt;
  return { value: goal + (change + temp) * decay, velocity: (velocity - omega * temp) * decay };
}

/** Seconds a camera move takes to mostly arrive. */
export const MOVE_TIME = 1.1;
/** Extra distance, in seconds of the target's travel: a long move pulls back and goes around
 * the map instead of through it. */
const PULL_BACK = 1.1;

/** Carries the camera from shot to shot without a cut or a jump. */
export class Rig {
  target: Vec3 = [0, 0, 0];
  from: Vec3;
  up: Vec3;
  distance: number;
  private goal: { target: Vec3; from: Vec3; distance: number; orbit: number };
  private aimed?: Shot;
  private velocity = { target: [0, 0, 0] as Vec3, angle: 0, distance: 0 };

  constructor(private readonly arena: Arena) {
    this.from = arena.flat
      ? [
          Math.cos(FLAT_TILT) * Math.SQRT1_2,
          Math.sin(FLAT_TILT),
          Math.cos(FLAT_TILT) * Math.SQRT1_2,
        ]
      : unit([1, 0.8, 1], [0, 0, 1]);
    this.up = this.level([0, 1, 0]);
    this.distance = wideDistance(arena);
    this.goal = { target: [0, 0, 0], from: this.from, distance: this.distance, orbit: 0 };
  }

  /** `up` with its part along the view removed. */
  private level(up: Vec3): Vec3 {
    return unit(sub(up, scale(this.from, dot(up, this.from))), this.up ?? [0, 0, 1]);
  }

  /** Head for a shot. Asking again for the shot already aimed at changes nothing. */
  aim(shot: Shot) {
    if (shot === this.aimed) {
      this.goal.distance = shot.distance;
      return;
    }
    this.aimed = shot;
    this.goal = {
      target: shot.target,
      // A flat map is always seen from above at the same tilt, on the side the camera is on.
      from: this.arena.flat || !shot.from ? this.goal.from : shot.from,
      distance: shot.distance,
      orbit: shot.orbit,
    };
  }

  /** Advance by `dt` seconds. */
  step(dt: number): { position: Vec3; target: Vec3; up: Vec3 } {
    const goal = this.goal;
    const axis: Vec3 = this.arena.flat ? [0, 1, 0] : this.up;
    goal.from = unit(turn(goal.from, axis, goal.orbit * dt), goal.from);

    const next: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const moved = damp(this.target[i], goal.target[i], this.velocity.target[i], MOVE_TIME, dt);
      next[i] = moved.value;
      this.velocity.target[i] = moved.velocity;
    }
    this.target = next;

    const angle = Math.acos(Math.max(-1, Math.min(1, dot(this.from, goal.from))));
    if (angle > 1e-6) {
      const moved = damp(angle, 0, this.velocity.angle, MOVE_TIME, dt);
      this.velocity.angle = moved.velocity;
      // Opposite directions have no shortest way round: go over the top.
      const around = unit(cross(this.from, goal.from), this.up);
      this.from = unit(turn(this.from, around, angle - moved.value), this.from);
    } else this.velocity.angle = 0;
    this.up = this.level(this.arena.flat ? [0, 1, 0] : this.up);

    const zoom = damp(
      Math.log(this.distance),
      Math.log(goal.distance),
      this.velocity.distance,
      MOVE_TIME,
      dt,
    );
    this.velocity.distance = zoom.velocity;
    this.distance = Math.exp(zoom.value);

    const speed = length(this.velocity.target);
    return {
      position: add(this.target, scale(this.from, this.distance + speed * PULL_BACK)),
      target: this.target,
      up: this.up,
    };
  }
}
