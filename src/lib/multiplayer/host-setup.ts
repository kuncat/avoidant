import type { MultiplayerSetup } from "./types";

/** The map shapes a multiplayer host chooses from, in the order the form shows them. */
export const SHAPES = [
  "flat",
  "icosahedron",
  "spheroid",
  "geodesicIcosphere",
  "tetrahedron",
  "cube",
  "octahedron",
  "dodecahedron",
] as const;
export type Shape = (typeof SHAPES)[number];
/** Cells in each map size. */
export const SIZE_CELLS = { small: 80, medium: 160, large: 320 } as const;
export type Size = keyof typeof SIZE_CELLS;
export const SIZES = Object.keys(SIZE_CELLS) as Size[];

/** What a host has chosen in a New Game form. */
export interface HostChoice {
  mode: MultiplayerSetup["mode"];
  shape: Shape;
  size: Size;
  matchMinutes: number;
  bordering: boolean;
  turnBased: boolean;
  turnTimer: boolean;
  turnSeconds: number;
  /** Null: a flood has no limit. */
  floodLimit: number | null;
  public: boolean;
}
/** What the form starts with. */
export const DEFAULT_CHOICE: HostChoice = {
  mode: "territory",
  shape: "icosahedron",
  size: "medium",
  matchMinutes: 60,
  bordering: false,
  turnBased: true,
  turnTimer: true,
  turnSeconds: 5,
  floodLimit: null,
  public: false,
};

/** The match a choice asks the server for. */
export function matchSetup(choice: HostChoice): MultiplayerSetup {
  const territory = choice.mode === "territory";
  return {
    public: choice.public,
    mode: choice.mode,
    map: choice.shape === "icosahedron" ? choice.size : `${choice.shape}-${choice.size}`,
    bordering: territory && choice.bordering,
    turnBased: territory && choice.turnBased,
    floodLimit: choice.floodLimit,
    matchMinutes: choice.matchMinutes,
    turnSeconds: choice.turnTimer ? choice.turnSeconds : null,
  };
}

// A remote has no number keys: it steps through these. The server accepts any whole number of
// minutes to 1,440, seconds to 86,400 and cells to 4,096.
export const MATCH_MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 480, 720, 1440];
export const TURN_SECONDS = [3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 300, 600];
export const FLOOD_LIMITS: (number | null)[] = [null, 0, 1, 2, 3, 5, 8, 12, 20, 40, 80, 160];

/** The value `by` steps along from `value`, stopping at each end. */
export function stepped<T>(values: readonly T[], value: T, by: number): T {
  const at = values.indexOf(value);
  return values[Math.min(values.length - 1, Math.max(0, at + by))];
}
