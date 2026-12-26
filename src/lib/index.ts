export { default as favicon } from "./assets/favicon.svg";
export { default as AvoidantGame } from "./components/AvoidantGame.svelte";

export type { CompetitiveConfig } from "./multiplayer/types";

export { default as AvoidantSpectator } from "./components/MultiplayerGame.svelte";
export type { Voice } from "./components/MatchStage.svelte";
export type { HostSession, MatchProgress, SpectatorSession } from "./multiplayer/types";
export { currentMatch, forgetMatch } from "./multiplayer/current-match";
