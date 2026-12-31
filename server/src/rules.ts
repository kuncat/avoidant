import { metric } from "../../../kuncat.com/multiplayer/server";
import init, { transition } from "../rules/avoidant_competitive";
import wasm from "../rules/avoidant_competitive_bg.wasm";
let ready: Promise<unknown> | undefined;
export async function rules(state: string, command: unknown): Promise<Result> {
  const started = performance.now();
  let outcome = "ok";
  try {
  ready ??= init({ module_or_path: wasm });
  await ready;
  const result = JSON.parse(transition(state, JSON.stringify(command)));
  if (result.error) outcome = "rejected";
  return result;
  } catch (error) { outcome = "error"; throw error; }
  finally { metric("avoidant", "rules.duration_ms", performance.now() - started, outcome); }
}
export interface Result {
  state: string;
  snapshot: Snapshot;
  error: string | null;
}
export interface Snapshot {
  revision: number;
  started: boolean;
  finished: boolean;
  deadline: number;
  startedAt: number | null;
  finishedAt: number | null;
  turnDeadline: number;
  turn: number | null;
  /** A screen without a seat may start the match. */
  hosted: boolean;
  /** Matches this room has returned to its lobby from. */
  play: number;
  options: {
    mode: "collaborative" | "territory";
    bordering: boolean;
    floodLimit: number | null;
    turnBased: boolean;
    matchMinutes?: number;
    turnSeconds?: number | null;
  };
  players: {
    id: string;
    name?: string;
    score: number;
    claims: number;
    voids: number;
    sequence: number;
    cumulativeMs: number;
    /** Removed by the host after the start: the seat stays, without its name. */
    removed?: boolean;
  }[];
  cells: { revealed: boolean; isVoid?: boolean; count?: number; owner: number | null }[];
}
