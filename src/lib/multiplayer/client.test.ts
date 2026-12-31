import { afterEach, expect, it, vi } from "vitest";
import { MatchClient } from "./client";
import type { CompetitiveConfig } from "./types";

afterEach(() => vi.unstubAllGlobals());
it("silences stale cell clicks without presenting gameplay rejections as connection failures", async () => {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    onmessage?: (event: { data: string }) => void;
    constructor() {
      sockets.push(this);
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
  const report = vi.fn();
  const config = {
    serverUrl: "https://game.example",
    account: { token: async () => "token" },
  } as CompetitiveConfig;
  const client = new MatchClient(config, "match", "player", vi.fn(), report, () => "Name");
  await client.connect();
  sockets[0].onmessage!({ data: JSON.stringify({ type: "error", error: "Cell unavailable" }) });
  expect(report).not.toHaveBeenCalled();
  sockets[0].onmessage!({ data: JSON.stringify({ type: "error", error: "Not your turn" }) });
  expect(report).toHaveBeenCalledWith("Not your turn");
  client.close();
});

it.each([1000, 1011])(
  "does not report expiration or reconnect after a finished snapshot (close %s)",
  async (code) => {
    let socket: FakeSocket;
    class FakeSocket {
      onmessage?: (event: { data: string }) => void;
      onclose?: (event: { code: number }) => void;
      constructor() {
        socket = this;
      }
      close() {}
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
    const report = vi.fn();
    const client = new MatchClient(
      {
        serverUrl: "https://game.example",
        account: { token: async () => "token" },
      } as CompetitiveConfig,
      "match",
      "player",
      vi.fn(),
      report,
      () => "Name",
    );
    await client.connect();
    socket!.onmessage!({
      data: JSON.stringify({
        type: "snapshot",
        snapshot: { version: 1, finished: true, players: [] },
      }),
    });
    socket!.onclose!({ code });
    expect(report).not.toHaveBeenCalled();
    client.close();
  },
);

function fakeSockets() {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number }) => void;
    constructor(public url: URL) {
      sockets.push(this);
    }
    send(data: string) {
      this.sent.push(data);
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  return sockets;
}
const config = {
  serverUrl: "https://game.example",
  account: { token: async () => "token" },
} as CompetitiveConfig;

it("a hosting screen connects with its own credential, starts and asks for another match", async () => {
  const sockets = fakeSockets();
  const fetched = vi.fn();
  vi.stubGlobal("fetch", fetched);
  const request = vi.fn().mockResolvedValue({ ticket: "host-ticket" });
  const client = new MatchClient(
    config,
    "match",
    "",
    vi.fn(),
    vi.fn(),
    () => "",
    undefined,
    undefined,
    request,
  );
  await client.connect();
  expect(request).toHaveBeenCalledWith("/matches/match/connect", { host: true });
  expect(fetched).not.toHaveBeenCalled();
  expect(sockets[0].url.searchParams.get("ticket")).toBe("host-ticket");
  client.start();
  client.again();
  expect(sockets[0].sent.map((text) => JSON.parse(text))).toEqual([
    { kind: "start" },
    { kind: "again" },
  ]);
  client.close();
});

it("a display that only watches never sends", async () => {
  const sockets = fakeSockets();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
  const client = new MatchClient(
    config,
    "match",
    "",
    vi.fn(),
    vi.fn(),
    () => "",
    undefined,
    "capability",
  );
  await client.connect();
  client.start();
  client.again();
  expect(sockets[0].sent).toEqual([]);
  client.close();
});

it("says when a finished room closed, and reconnects again once another match began", async () => {
  vi.useFakeTimers();
  try {
    const sockets = fakeSockets();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
    const report = vi.fn();
    const ended = vi.fn();
    const client = new MatchClient(config, "match", "player", vi.fn(), report, () => "Name");
    client.onended = ended;
    await client.connect();
    const snapshot = (finished: boolean, play: number) =>
      sockets[0].onmessage!({
        data: JSON.stringify({
          type: "snapshot",
          snapshot: { version: 1, finished, play, players: [] },
        }),
      });
    snapshot(true, 0);
    snapshot(false, 1);
    sockets[0].onclose!({ code: 1006 });
    expect(ended).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith(expect.any(String), true);
    snapshot(true, 1);
    sockets[0].onclose!({ code: 1000 });
    expect(ended).toHaveBeenCalledOnce();
    client.close();
  } finally {
    vi.useRealTimers();
  }
});

it("removes and reports a player, and hears when its own player was removed", async () => {
  const sockets = fakeSockets();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
  const report = vi.fn();
  const client = new MatchClient(config, "match", "me", vi.fn(), report, () => "Name");
  await client.connect();
  const say = (value: unknown) => sockets[0].onmessage!({ data: JSON.stringify(value) });

  const reported = client.reportPlayer("rude");
  const refused = client.reportPlayer("ghost");
  client.remove("rude");
  expect(sockets[0].sent.map((text) => JSON.parse(text))).toEqual([
    { kind: "report", player: "rude" },
    { kind: "report", player: "ghost" },
    { kind: "remove", player: "rude" },
  ]);
  say({ type: "reported", player: "rude" });
  await reported;
  // A refusal answers the oldest report still waiting, and is not shown as a game error.
  say({ type: "error", error: "Cannot report player" });
  await expect(refused).rejects.toThrow("Cannot report player");
  expect(report).not.toHaveBeenCalled();

  // The host removed this player: said once, and the client stays away.
  say({ type: "removed" });
  sockets[0].onclose!({ code: 4003 });
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith("The host removed you from the game.");
  expect(sockets).toHaveLength(1);
});

it("a report that the socket never answered fails when the connection is lost", async () => {
  const sockets = fakeSockets();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
  const client = new MatchClient(config, "match", "me", vi.fn(), vi.fn(), () => "Name");
  await client.connect();
  const waiting = client.reportPlayer("rude");
  sockets[0].onclose!({ code: 1006 });
  await expect(waiting).rejects.toThrow();
  client.close();
});

it("blocks a player, hearing the server's words when it does not", async () => {
  const sockets = fakeSockets();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
  const report = vi.fn();
  const client = new MatchClient(config, "match", "me", vi.fn(), report, () => "Name");
  await client.connect();
  const say = (value: unknown) => sockets[0].onmessage!({ data: JSON.stringify(value) });

  const blocked = client.blockPlayer("rude");
  const unrecorded = client.blockPlayer("rude");
  const reported = client.reportPlayer("rude");
  expect(sockets[0].sent.map((text) => JSON.parse(text))).toEqual([
    { kind: "block", player: "rude" },
    { kind: "block", player: "rude" },
    { kind: "report", player: "rude" },
  ]);
  say({ type: "blocked", player: "rude" });
  await blocked;
  // A refusal answers the oldest block still waiting, and no report.
  say({ type: "error", error: "Block not recorded; try again" });
  await expect(unrecorded).rejects.toThrow("Block not recorded; try again");
  say({ type: "reported", player: "rude" });
  await reported;
  expect(report).not.toHaveBeenCalled();

  // A block the socket never answered fails when the connection is lost.
  const waiting = client.blockPlayer("ghost");
  sockets[0].onclose!({ code: 1006 });
  await expect(waiting).rejects.toThrow();
  client.close();
});

it("a display that only watches blocks nobody", async () => {
  const sockets = fakeSockets();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ticket: "test" })));
  const client = new MatchClient(
    config,
    "match",
    "",
    vi.fn(),
    vi.fn(),
    () => "",
    undefined,
    "capability",
  );
  await client.connect();
  await expect(client.blockPlayer("rude")).rejects.toThrow();
  expect(sockets[0].sent).toEqual([]);
  client.close();
});
