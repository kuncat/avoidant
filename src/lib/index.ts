export { default as favicon } from "./assets/favicon.svg";
export { default as AvoidantGame } from "./components/AvoidantGame.svelte";

export type { CompetitiveConfig } from "./multiplayer/types";

export { default as AvoidantSpectator } from "./components/MultiplayerGame.svelte";
export { default as AvoidantHostSetup } from "./components/HostSetup.svelte";
export type {
  DeviceVoice,
  HostSession,
  MatchProgress,
  MultiplayerSetup,
  SpectatorSession,
  Voice,
} from "./multiplayer/types";
export { currentMatch, forgetMatch } from "./multiplayer/current-match";
