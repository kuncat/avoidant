import type { MatchSnapshot } from "$lib/multiplayer/types";

/** Something that happened between two snapshots of a match, as a spectator would name it. */
export type Play =
  | { kind: "start" }
  | {
      /** A player opened cells. */
      kind: "open";
      player: number;
      cells: number[];
      /** Cells of those that became the player's territory. */
      claimed: number;
      /** The count shown on the cell when exactly one opened. */
      count?: number;
    }
  | { kind: "void"; player: number; cells: number[] }
  | { kind: "pass"; player: number }
  | { kind: "timeout"; player: number }
  | { kind: "lead"; player: number }
  | { kind: "level"; score: number }
  | {
      kind: "finish";
      /** Nobody when the best score is shared, or when everyone played as one team. */
      winner: number | null;
      /** The winning score, or the team's. */
      score: number;
      team: boolean;
    };

function leaders(snapshot: MatchSnapshot): number[] {
  const best = Math.max(...snapshot.players.map((p) => p.score));
  return snapshot.players.flatMap((p, i) => (p.score === best ? [i] : []));
}

/** The plays that turn `previous` into `next`, in the order a commentator would call them. */
export function plays(previous: MatchSnapshot, next: MatchSnapshot): Play[] {
  if (next.play !== previous.play) return [];
  const found: Play[] = [];
  if (!previous.started && next.started) found.push({ kind: "start" });
  if (!next.started) return found;

  const opened = next.cells.flatMap((c, i) =>
    c.revealed && !previous.cells[i]?.revealed ? [i] : [],
  );
  const movers = next.players.flatMap((p, i) =>
    previous.players[i] && p.sequence > previous.players[i].sequence ? [i] : [],
  );
  for (const player of movers) {
    const before = previous.players[player];
    const after = next.players[player];
    // With several movers in one step, each is credited the cells it now owns; a lone mover
    // is credited everything that opened.
    const cells =
      movers.length === 1 ? opened : opened.filter((i) => next.cells[i].owner === player);
    if (after.voids > before.voids) {
      const voids = cells.filter((i) => next.cells[i].isVoid);
      found.push({ kind: "void", player, cells: voids.length ? voids : cells });
    } else if (cells.length) {
      found.push({
        kind: "open",
        player,
        cells,
        claimed: after.claims - before.claims,
        ...(cells.length === 1 ? { count: next.cells[cells[0]].count ?? 0 } : {}),
      });
    } else found.push({ kind: "pass", player });
  }
  if (
    !movers.length &&
    !next.finished &&
    previous.turn !== null &&
    next.turn !== null &&
    next.turn !== previous.turn
  )
    found.push({ kind: "timeout", player: previous.turn });

  if (next.finished && !previous.finished) {
    const first = leaders(next);
    found.push({
      kind: "finish",
      winner: next.options.mode === "territory" && first.length === 1 ? first[0] : null,
      score:
        next.options.mode === "territory"
          ? next.players[first[0]].score
          : next.players.reduce((sum, p) => sum + p.score, 0),
      team: next.options.mode !== "territory",
    });
  } else if (next.options.mode === "territory" && next.players.length > 1) {
    const was = leaders(previous);
    const now = leaders(next);
    if (now.length === 1 && (was.length !== 1 || was[0] !== now[0]))
      found.push({ kind: "lead", player: now[0] });
    else if (now.length > 1 && was.length === 1 && next.players[now[0]].score > 0)
      found.push({ kind: "level", score: next.players[now[0]].score });
  }
  return found;
}
