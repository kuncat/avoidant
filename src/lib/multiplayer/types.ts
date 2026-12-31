import type { Readable } from "svelte/store";
import type { CellMetadataEntry, MapCell, Pulse } from "$lib/wasm/avoidant_wasm";
export type BoardPulse = Pick<
  Pulse,
  "id" | "createdAtMs" | "durationMs" | "position" | "originCell" | "isRemote" | "maxRadius"
>;
export interface BoardState {
  cells: Readable<MapCell[]>;
  cellMetadata: Readable<CellMetadataEntry[]>;
  uiState: { pulses: Readable<BoardPulse[]> };
  elevationMin: number;
  elevationMax: number;
  queueExplorePulse(index: number, x: number, y: number, z: number): void;
}
/** Whatever reads commentary aloud. */
export interface Voice {
  /** Resolves after playback ends, fails, or is explicitly cancelled. */
  speak(text: string, locale: string): Promise<void>;
  cancel(): void;
}
/** A device's own speech. */
export interface DeviceVoice extends Voice {
  /** The voice the device reads this language with; null when it has none. */
  reads(locale: string): string | null;
  /** Calls back when the device's voices change. Returns how to stop. */
  watch(changed: () => void): () => void;
}
export interface SpectatorSession {
  id: string;
  capability: string;
  invitationUrl?: string;
}
/** A screen that hosts a match without a seat, using its own credential. */
export interface HostSession {
  id: string;
  /** A JSON POST to the game server that carries the screen's credential. */
  request(path: string, body: unknown): Promise<unknown>;
}
/** What a hosting screen needs to offer its own controls. */
export interface MatchProgress {
  started: boolean;
  finished: boolean;
  players: number;
  /** The room closed after its last match. */
  ended: boolean;
}
export interface CompetitiveConfig {
  tvPair?: { id: string; claim: string };
  serverUrl: string;
  account: {
    login(register?: boolean): Promise<void>;
    logout(): Promise<void>;
    completeLogin(): Promise<void>;
    token(): Promise<string>;
    account(): Promise<{ id: string; username?: string; capabilities: string[] } | null>;
  };
}
export interface MatchSnapshot {
  version: number;
  revision: number;
  started: boolean;
  finished: boolean;
  turn: number | null;
  turnDeadline: number;
  deadline: number;
  startedAt: number | null;
  finishedAt: number | null;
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
    /** The host removed this player mid-match: the seat stays, without a name or a turn. */
    removed?: boolean;
  }[];
  cells: { revealed: boolean; isVoid?: boolean; count?: number; owner: number | null }[];
}
export const PLAYER_COLORS = [
  "#38bdf8",
  "#fb7185",
  "#a3e635",
  "#c084fc",
  "#fbbf24",
  "#2dd4bf",
  "#fb923c",
  "#e879f9",
];

export interface MultiplayerSetup {
  public?: boolean;
  mode: "collaborative" | "territory";
  map: string;
  bordering: boolean;
  turnBased: boolean;
  floodLimit: number | null;
  matchMinutes?: number;
  turnSeconds?: number | null;
}

export interface MatchHistory {
  replayAvailable?: boolean;
  id: string;
  map: string;
  options: MatchSnapshot["options"];
  startedAt: number | null;
  finishedAt: number;
  players: MatchSnapshot["players"];
}
