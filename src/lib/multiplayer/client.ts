import { m } from "$lib/paraglide/messages";
import type { CompetitiveConfig, MatchSnapshot } from "./types";
/** One pending action at a time; retries reuse the sequence after reconnection. */
export class MatchClient {
  private socket?: WebSocket;
  private pending?: { kind: "move"; sequence: number; action: unknown };
  private stopped = false;
  private finished = false;
  private retry?: ReturnType<typeof setTimeout>;
  private retryCount = 0;
  /** Reports the server has yet to answer, oldest first: it answers them in order. */
  private reports: { resolve: () => void; reject: (error: Error) => void }[] = [];
  /** Blocks the server has yet to answer, oldest first. */
  private blocks: { resolve: () => void; reject: (error: Error) => void }[] = [];
  /** The room closed after its last match; it takes no further requests. */
  onended?: () => void;
  constructor(
    private config: CompetitiveConfig,
    public id: string,
    private actor: string,
    private receive: (s: MatchSnapshot, map: string, neighbors: number[][]) => void,
    private report: (s: string, reconnect?: boolean) => void,
    private playerName: () => string,
    private invitationReceived?: (url: string) => void,
    private spectatorCapability?: string,
    /** A screen hosting without a seat sends its own credential through this. */
    private hostRequest?: (path: string, body: unknown) => Promise<unknown>,
  ) {}
  async connect() {
    clearTimeout(this.retry);
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.close();
    }
    try {
      const data = (
        this.hostRequest
          ? await this.hostRequest(`/matches/${this.id}/connect`, { host: true })
          : await this.request()
      ) as { ticket: string; id?: string; invitationUrl?: string };
      if (this.stopped) return;
      if (data.id) this.id = data.id;
      if (data.invitationUrl) this.invitationReceived?.(data.invitationUrl);
      const url = new URL(`${this.config.serverUrl}/matches/${this.id}/socket`);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("ticket", data.ticket);
      this.socket = new WebSocket(url);
      this.socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.type === "removed") {
          // The host removed this player: the room takes them back at no time.
          this.stopped = true;
          clearTimeout(this.retry);
          this.report(m.players_removed());
          return;
        }
        if (message.type === "reported") {
          this.reports.shift()?.resolve();
          return;
        }
        if (message.type === "error" && /report/i.test(message.error) && this.reports.length) {
          this.reports.shift()!.reject(new Error(message.error));
          return;
        }
        if (message.type === "blocked") {
          this.blocks.shift()?.resolve();
          return;
        }
        if (message.type === "error" && /block/i.test(message.error) && this.blocks.length) {
          this.blocks.shift()!.reject(new Error(message.error));
          return;
        }
        if (message.type === "error") {
          this.pending = undefined;
          if (message.error !== "Cell unavailable") this.report(message.error);
          return;
        }
        if (message.type !== "snapshot") return;
        const s: MatchSnapshot = message.snapshot;
        if (s.version !== 1) {
          this.report(m.error_match_version());
          this.close();
          return;
        }
        const player = s.players.find((p) => p.id === this.actor);
        if (this.pending && player && player.sequence >= this.pending.sequence)
          this.pending = undefined;
        this.finished = s.finished;
        this.retryCount = 0;
        this.receive(s, message.map, message.neighbors);
        if (this.pending) this.socket?.send(JSON.stringify(this.pending));
      };
      this.socket.onclose = (event) => {
        for (const waiting of [...this.reports.splice(0), ...this.blocks.splice(0)])
          waiting.reject(new Error(m.error_connection_interrupted()));
        if (this.stopped) return;
        if (this.finished) {
          this.onended?.();
          return;
        }
        if (event.code === 1000) {
          this.report(m.status_match_expired());
          return;
        }
        this.report(m.status_reconnecting(), true);
        this.retry = setTimeout(
          () => void this.connect(),
          Math.min(1000 * 2 ** this.retryCount++, 15000),
        );
      };
      this.socket.onerror = () => this.report(m.error_connection_interrupted(), true);
    } catch (error) {
      this.report(error instanceof Error ? error.message : m.error_connection_failed(), true);
      if ((this.spectatorCapability || this.hostRequest) && !this.stopped && !this.finished) {
        this.retry = setTimeout(
          () => void this.connect(),
          Math.min(1000 * 2 ** this.retryCount++, 15000),
        );
      }
    }
  }
  private async request() {
    const response = await fetch(
      `${this.config.serverUrl}/matches/${this.id}/${this.spectatorCapability ? "watch" : "connect"}`,
      {
        method: "POST",
        headers: {
          Authorization: this.spectatorCapability
            ? `Spectator ${this.spectatorCapability}`
            : `Bearer ${await this.config.account.token()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: this.playerName().trim() }),
      },
    );
    const data = await response.json();
    if (!response.ok)
      throw new Error(
        data.error === "Invalid player name"
          ? m.error_player_name()
          : (data.error ?? m.error_match_join()),
      );
    return data;
  }
  start() {
    if (!this.spectatorCapability) this.send({ kind: "start" });
  }
  /** Returns a finished match to its lobby with the players still connected. */
  again() {
    if (!this.spectatorCapability) this.send({ kind: "again" });
  }
  /** Takes a player out of the room for good. Only the host's is acted on. */
  remove(player: string) {
    if (!this.spectatorCapability) this.send({ kind: "remove", player });
  }
  /** Reports a player for review; resolves once the report is recorded. */
  reportPlayer(player: string) {
    return new Promise<void>((resolve, reject) => {
      if (this.spectatorCapability || this.socket?.readyState !== WebSocket.OPEN)
        return reject(new Error(m.error_connection_interrupted()));
      this.reports.push({ resolve, reject });
      this.send({ kind: "report", player });
    });
  }
  /** Blocks a player: this account and theirs are not seated together again. Resolves once the
   * block is recorded; the host's also removes the player. */
  blockPlayer(player: string) {
    return new Promise<void>((resolve, reject) => {
      if (this.spectatorCapability || this.socket?.readyState !== WebSocket.OPEN)
        return reject(new Error(m.error_connection_interrupted()));
      this.blocks.push({ resolve, reject });
      this.send({ kind: "block", player });
    });
  }
  move(sequence: number, action: unknown) {
    if (this.spectatorCapability || this.pending) return;
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.report(m.error_reconnect_to_play(), true);
      return;
    }
    this.pending = { kind: "move", sequence, action };
    this.send(this.pending);
  }
  private send(value: unknown) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(value));
  }
  close() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.socket?.close();
  }
}
