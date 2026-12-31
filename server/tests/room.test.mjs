import { test as nodeTest, after } from "node:test";
const test = (name, run) => nodeTest(name, { timeout: 15_000 }, run);
import assert from "node:assert/strict";
import { replay } from "../scripts/replay.mjs";
import { database, actorId } from "./local-database.mjs";
const databases = new Map();
after(async () => {
  for (const pg of databases.values()) await (await pg).db.close();
});
import { Miniflare } from "miniflare";
import { readdirSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

function runtime(requireEntitlement = "false", persist, authTtl = 900_000) {
  const key = persist ?? Symbol();
  if (!databases.has(key)) databases.set(key, database());
  const pg = databases.get(key);
  let speechCalls = 0;
  const reports = [];
  const blocks = [];
  const admits = [];
  // The Accounts service's player-safety entrypoint: tests replace `admit` and `block`.
  const safety = {
    /** Answers whether `account` may be seated with `others`. */
    admit: () => Response.json({ refusal: null }),
    /** Whether a block is recorded. */
    block: true,
  };
  const mf = new Miniflare({
    modules: [
      { type: "ESModule", path: resolve("dist/index.js") },
      ...readdirSync("dist")
        .filter((f) => f.endsWith(".wasm"))
        .map((f) => ({ type: "CompiledWasm", path: resolve("dist", f) })),
    ],
    compatibilityDate: "2026-06-01",
    durableObjectsPersist: persist,
    r2Buckets: ["REPLAYS"],
    r2Persist: persist ? `${persist}/r2` : undefined,
    durableObjects: { MATCHES: { className: "MatchRoom", useSQLite: true } },
    bindings: {
      DATABASE_URL: "postgresql://test:test@db.test/kuncat",
      ALLOWED_ORIGINS: "https://games.example",
      PACKAGED_TV_ORIGINS: "null,file://tv.example",
      ACCOUNT_API: "https://accounts.example",
    },
    serviceBindings: {
      PLAYER_SAFETY: async (request) => {
        const path = new URL(request.url).pathname;
        const body = await request.json();
        if (path === "/admit") {
          admits.push(body);
          return safety.admit(body);
        }
        if (path === "/block") {
          if (!safety.block) return new Response(null, { status: 503 });
          blocks.push(body);
        } else if (path === "/report") reports.push(body);
        else return new Response(null, { status: 404 });
        return Response.json({ outcome: "recorded" });
      },
      SPEECH: async (request) => {
        speechCalls++;
        const input = await request.json();
        assert.equal(input.game, "avoidant");
        return Response.json({ key: "a".repeat(64), contentType: "audio/mpeg", audio: "//uQAA==" });
      },
    },
    outboundService: async (request) => {
      if (new URL(request.url).pathname === "/sql") return (await pg).fetch(request);
      const path = new URL(request.url).pathname;
      const credential = request.headers.get("Authorization");
      // A TV's device credential answers on its own route as the account that approved it.
      const token =
        path === "/v1/tv/me"
          ? credential === TV_CREDENTIAL
            ? "Bearer a"
            : null
          : path === "/v1/me"
            ? credential
            : null;
      if (!["Bearer a", "Bearer b", "Bearer c"].includes(token))
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      return Response.json({
        id: await (await pg).account(token.slice(7)),
        capabilities: requireEntitlement === "false" && token === "Bearer a" ? ["games:host"] : [],
        expiresAt: Date.now() + authTtl,
      });
    },
  });
  const dispose = mf.dispose.bind(mf);
  mf.dispose = async () => {
    await dispose();
    if (!persist) {
      await (await pg).db.close();
      databases.delete(key);
    }
  };
  mf.speechCalls = () => speechCalls;
  mf.reports = () => reports;
  mf.blocks = () => blocks;
  mf.admits = () => admits;
  mf.safety = safety;
  return mf;
}
const TV_CREDENTIAL = `TV ABCDEFGH.${"0a".repeat(32)}`;
const territory = {
  map: "small",
  mode: "territory",
  bordering: false,
  turnBased: true,
  floodLimit: 0,
  turnSeconds: null,
};
/** A socket for a screen that hosts without a seat. */
async function hostSocket(mf, id, from) {
  const connected = await mf.dispatchFetch(`https://game.example/matches/${id}/connect`, {
    method: "POST",
    headers: from,
    body: JSON.stringify({ host: true }),
  });
  assert.equal(connected.status, 200);
  const upgrade = await mf.dispatchFetch(
    `https://game.example/matches/${id}/socket?ticket=${(await connected.json()).ticket}`,
    { headers: { ...(from.Origin ? { Origin: from.Origin } : {}), Upgrade: "websocket" } },
  );
  assert.equal(upgrade.status, 101);
  const errors = [];
  upgrade.webSocket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.type === "error") errors.push(message.error);
  });
  upgrade.webSocket.accept();
  return { ws: upgrade.webSocket, errors };
}
/** Three passes end a two-player turn-based match after one claim. */
async function playOut(a, b, play) {
  const current = (m) => m.type === "snapshot" && m.snapshot.play === play;
  await a.next((m) => current(m) && m.snapshot.started);
  a.ws.send(JSON.stringify({ kind: "move", sequence: 1, action: { kind: "select", cell: 0 } }));
  await b.next((m) => current(m) && m.snapshot.turn === 1);
  b.ws.send(JSON.stringify({ kind: "move", sequence: 1, action: { kind: "pass" } }));
  await a.next((m) => current(m) && m.snapshot.players[1]?.sequence === 1);
  await new Promise((resolve) => setTimeout(resolve, 450));
  a.ws.send(JSON.stringify({ kind: "move", sequence: 2, action: { kind: "pass" } }));
  return (await b.next((m) => current(m) && m.snapshot.finished)).snapshot;
}
const headers = (actor = "a") => ({
  Origin: "https://games.example",
  Authorization: `Bearer ${actor}`,
  "Content-Type": "application/json",
});
async function post(mf, path, body, actor = "a") {
  return mf.dispatchFetch(`https://game.example${path}`, {
    method: "POST",
    headers: headers(actor),
    body: JSON.stringify(body),
  });
}
async function connect(mf, id, actor, name) {
  const res = await post(mf, `/matches/${id}/connect`, { name }, actor);
  assert.equal(res.status, 200);
  const { ticket, preview } = await res.json();
  assert.deepEqual(Object.keys(preview).sort(), ["bordering", "map", "mode"]);
  assert.equal(typeof preview.map, "string");
  assert.ok(["collaborative", "territory"].includes(preview.mode));
  assert.equal(typeof preview.bordering, "boolean");
  const upgrade = await mf.dispatchFetch(
    `https://game.example/matches/${id}/socket?ticket=${ticket}`,
    { headers: { Origin: "https://games.example", Upgrade: "websocket" } },
  );
  assert.equal(upgrade.status, 101);
  const ws = upgrade.webSocket;
  const messages = [];
  const waiters = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    messages.push(message);
    for (const wake of waiters.splice(0)) wake();
  });
  ws.accept();
  async function next(predicate) {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const index = messages.findIndex(predicate);
      if (index >= 0) return messages.splice(index, 1)[0];
      await new Promise((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    throw new Error("Timed out waiting for snapshot");
  }
  return { ws, next, ticket };
}

test("trusted territory lifecycle, redaction, membership, tickets and idempotency", async () => {
  const mf = runtime();
  try {
    const created = await post(mf, "/matches", {
      map: "small",
      mode: "territory",
      bordering: false,
      turnBased: false,
      floodLimit: 3,
    });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    for (const name of ["", " ", "a".repeat(33), "line\nbreak", 42]) {
      assert.equal((await post(mf, `/matches/${id}/connect`, { name }, "b")).status, 400);
    }
    const a = await connect(mf, id, "a", "  আশা  ");
    const b = await connect(mf, id, "b", "Bela");
    a.ws.send(JSON.stringify({ kind: "start" }));
    const initial = (await a.next((m) => m.type === "snapshot" && m.snapshot.started)).snapshot;
    assert.equal(initial.players.length, 2);
    assert.deepEqual(
      initial.players.map((p) => p.name),
      ["আশা", "Bela"],
    );
    for (const c of initial.cells.filter((c) => !c.revealed)) {
      assert.equal(c.isVoid, undefined);
      assert.equal(c.count, undefined);
    }
    const replay = await mf.dispatchFetch(
      `https://game.example/matches/${id}/socket?ticket=${a.ticket}`,
      { headers: { Origin: "https://games.example", Upgrade: "websocket" } },
    );
    assert.equal(replay.status, 401);
    const cell = initial.cells.findIndex((c) => !c.revealed);
    const action = { kind: "move", sequence: 1, action: { kind: "select", cell } };
    a.ws.send(JSON.stringify(action));
    const moved = (
      await a.next((m) => m.type === "snapshot" && m.snapshot.players[0].sequence === 1)
    ).snapshot;
    assert.equal(moved.cells[cell].revealed, true);
    assert.ok(moved.players[0].claims <= 2);
    a.ws.send(JSON.stringify(action));
    const repeated = (
      await a.next((m) => m.type === "snapshot" && m.snapshot.players[0].sequence === 1)
    ).snapshot;
    assert.equal(repeated.revision, moved.revision);
    assert.equal(repeated.players[0].score, moved.players[0].score);
    a.ws.close();
    const reconnected = await connect(mf, id, "a");
    const restored = (await reconnected.next((m) => m.type === "snapshot")).snapshot;
    assert.equal(restored.players[0].sequence, 1);
    b.ws.close();
    reconnected.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("login, origin and entitlement failures deny creation", async () => {
  const mf = runtime("true");
  try {
    assert.equal((await post(mf, "/matches", {}, "invalid")).status, 401);
    assert.equal((await post(mf, "/matches", {})).status, 403);
    const bad = await mf.dispatchFetch("https://game.example/matches", {
      method: "POST",
      headers: { Origin: "https://attacker.example" },
    });
    assert.equal(bad.status, 403);
  } finally {
    await mf.dispose();
  }
});

test("a packaged TV app is admitted on display routes whatever Origin its engine sends", async () => {
  // An LG app is a local file. Measured on a TV: its POSTs carry `Origin: null`, its GETs
  // none, its socket the app's file address. Display routes are guarded by their own
  // capabilities (pairing claim, viewer and spectator tokens), never by Origin.
  const mf = runtime();
  try {
    const created = await post(mf, "/matches", {
      map: "small",
      mode: "territory",
      bordering: false,
      turnBased: false,
      floodLimit: 3,
    });
    const { id } = await created.json();
    for (const origin of [undefined, "null", "file://tv.example"]) {
      const from = (extra = {}) => ({
        ...(origin === undefined ? {} : { Origin: origin }),
        ...extra,
      });
      const paired = await mf.dispatchFetch("https://game.example/tv", {
        method: "POST",
        headers: from(),
      });
      assert.equal(paired.status, 201, `pair from ${origin}`);
      const pair = await paired.json();
      const polled = await mf.dispatchFetch(`https://game.example/tv/${pair.id}`, {
        headers: from({ Authorization: `TV ${pair.viewer}` }),
      });
      assert.equal(polled.status, 200, `poll from ${origin}`);
      // A reply to a request that named an origin names it back; one that named none does not.
      assert.equal(
        polled.headers.get("Access-Control-Allow-Origin"),
        origin ?? null,
        `CORS for ${origin}`,
      );
      const attached = await mf.dispatchFetch(`https://game.example/tv/${pair.id}/attach`, {
        method: "POST",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ claim: pair.claim, code: id }),
      });
      assert.equal(attached.status, 200);
      const { display } = await (
        await mf.dispatchFetch(`https://game.example/tv/${pair.id}`, {
          headers: from({ Authorization: `TV ${pair.viewer}` }),
        })
      ).json();
      const watched = await mf.dispatchFetch(`https://game.example/matches/${id}/watch`, {
        method: "POST",
        headers: from({ Authorization: `Spectator ${display.capability}` }),
      });
      assert.equal(watched.status, 200, `watch from ${origin}`);
      const socket = await mf.dispatchFetch(
        `https://game.example/matches/${id}/socket?ticket=${(await watched.json()).ticket}`,
        { headers: from({ Upgrade: "websocket" }) },
      );
      assert.equal(socket.status, 101, `socket from ${origin}`);
      socket.webSocket.accept();
      socket.webSocket.close();
    }
  } finally {
    await mf.dispose();
  }
});

test("account and player routes stay closed to a packaged app and to a missing Origin", async () => {
  const mf = runtime();
  try {
    for (const origin of [undefined, "null", "file://tv.example", "file://other.example"]) {
      const from = origin === undefined ? {} : { Origin: origin };
      const create = await mf.dispatchFetch("https://game.example/matches", {
        method: "POST",
        headers: { ...from, Authorization: "Bearer a", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(create.status, 403, `create from ${origin}`);
      const attach = await mf.dispatchFetch(
        `https://game.example/tv/${crypto.randomUUID()}/attach`,
        {
          method: "POST",
          headers: { ...from, "Content-Type": "application/json" },
          body: "{}",
        },
      );
      assert.equal(attach.status, 403, `attach from ${origin}`);
    }
    // An unlisted file address is no TV.
    const stranger = await mf.dispatchFetch("https://game.example/tv", {
      method: "POST",
      headers: { Origin: "file://other.example" },
    });
    assert.equal(stranger.status, 403);
  } finally {
    await mf.dispose();
  }
});

test("room state survives runtime restart", async () => {
  const persist = mkdtempSync(`${tmpdir()}/avoidant-room-`);
  let mf = runtime("false", persist);
  try {
    const created = await post(mf, "/matches", {
      map: "medium",
      mode: "territory",
      bordering: false,
      turnBased: true,
      floodLimit: null,
    });
    const { id } = await created.json();
    const a = await connect(mf, id, "a"),
      b = await connect(mf, id, "b");
    a.ws.send(JSON.stringify({ kind: "start" }));
    const before = (await a.next((m) => m.type === "snapshot" && m.snapshot.started)).snapshot;
    a.ws.close();
    b.ws.close();
    await mf.dispose();
    mf = runtime("false", persist);
    const restored = await connect(mf, id, "a");
    const after = (await restored.next((m) => m.type === "snapshot")).snapshot;
    assert.ok(after.players[0].cumulativeMs >= before.players[0].cumulativeMs);
    before.players[0].cumulativeMs = after.players[0].cumulativeMs;
    assert.deepEqual(after, before);
    restored.ws.close();
  } finally {
    await mf.dispose();
    rmSync(persist, { recursive: true, force: true });
  }
});

test("expired authentication cannot move on an existing socket", async () => {
  const mf = runtime("false", undefined, 500);
  try {
    const created = await post(mf, "/matches", {
      map: "small",
      mode: "territory",
      bordering: false,
      turnBased: true,
      floodLimit: 0,
    });
    const { id } = await created.json();
    const a = await connect(mf, id, "a");
    await new Promise((r) => setTimeout(r, 600));
    const closed = new Promise((resolve) =>
      a.ws.addEventListener("close", resolve, { once: true }),
    );
    a.ws.send(JSON.stringify({ kind: "start" }));
    assert.equal((await closed).code, 4001);
  } finally {
    await mf.dispose();
  }
});

test("flood limits are validated and every catalog preset creates a match", async () => {
  const mf = runtime();
  const options = {
    map: "large",
    mode: "territory",
    bordering: true,
    turnBased: false,
    floodLimit: 0,
  };
  try {
    for (const floodLimit of [-1, 1.5, "infinite", 4097])
      assert.equal((await post(mf, "/matches", { ...options, floodLimit })).status, 400);
    for (const map of Object.keys(JSON.parse(readFileSync("src/catalog.json", "utf8"))))
      assert.equal((await post(mf, "/matches", { ...options, map })).status, 201);
  } finally {
    await mf.dispose();
  }
});

test("collaborative rooms authenticate teammates and share authoritative state without ownership", async () => {
  const mf = runtime();
  try {
    const response = await post(mf, "/matches", {
      map: "small",
      mode: "collaborative",
      bordering: true,
      turnBased: true,
      floodLimit: 0,
    });
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const a = await connect(mf, id, "a");
    const b = await connect(mf, id, "b");
    a.ws.send(JSON.stringify({ kind: "start" }));
    const initial = (await b.next((m) => m.type === "snapshot" && m.snapshot.started)).snapshot;
    assert.equal(initial.turn, null);
    assert.equal(initial.options.bordering, false);
    const cell = initial.cells.findIndex((c) => !c.revealed);
    b.ws.send(JSON.stringify({ kind: "move", sequence: 1, action: { kind: "select", cell } }));
    const changed = (
      await a.next((m) => m.type === "snapshot" && m.snapshot.players[1]?.sequence === 1)
    ).snapshot;
    assert.equal(changed.cells[cell].revealed, true);
    assert.ok(changed.cells.every((c) => c.owner === null));
    const c = await connect(mf, id, "c");
    const joined = (await c.next((m) => m.type === "snapshot" && m.snapshot.players.length === 3))
      .snapshot;
    assert.equal(joined.cells[cell].revealed, true);
    assert.ok(
      joined.cells
        .filter((c) => !c.revealed)
        .every((c) => c.isVoid === undefined && c.count === undefined),
    );
    for (const socket of [a, b, c]) socket.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("host durations are bounded and disabled turn timers retain only match expiry", async () => {
  const mf = runtime();
  try {
    const options = {
      map: "small",
      mode: "territory",
      bordering: false,
      turnBased: true,
      floodLimit: 0,
      matchMinutes: 1440,
      turnSeconds: null,
    };
    for (const patch of [
      { matchMinutes: 1441 },
      { matchMinutes: 0 },
      { matchMinutes: 1.5 },
      { turnSeconds: 0 },
      { turnSeconds: 86401 },
    ]) {
      assert.equal((await post(mf, "/matches", { ...options, ...patch })).status, 400);
    }
    const created = await post(mf, "/matches", options);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Bela");
    const before = Date.now();
    a.ws.send(JSON.stringify({ kind: "start" }));
    const { snapshot } = await a.next((m) => m.type === "snapshot" && m.snapshot.started);
    assert.equal(snapshot.options.matchMinutes, 1440);
    assert.equal(snapshot.options.turnSeconds, null);
    assert.equal(snapshot.turnDeadline, 0);
    assert.ok(snapshot.deadline >= before + 86400000);
    assert.ok(snapshot.deadline <= Date.now() + 86400000);
    a.ws.close();
    b.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("completed times survive restart in private history", async () => {
  const persist = mkdtempSync(`${tmpdir()}/avoidant-history-`);
  let mf = runtime("false", persist);
  try {
    const { id } = await (
      await post(mf, "/matches", {
        map: "small",
        mode: "territory",
        bordering: false,
        turnBased: true,
        floodLimit: 0,
        turnSeconds: null,
      })
    ).json();
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Bela");
    a.ws.send(JSON.stringify({ kind: "start" }));
    await a.next((m) => m.type === "snapshot" && m.snapshot.started);
    a.ws.send(JSON.stringify({ kind: "move", sequence: 1, action: { kind: "select", cell: 0 } }));
    await b.next((m) => m.type === "snapshot" && m.snapshot.turn === 1);
    b.ws.send(JSON.stringify({ kind: "move", sequence: 1, action: { kind: "pass" } }));
    await a.next((m) => m.type === "snapshot" && m.snapshot.players[1]?.sequence === 1);
    await new Promise((resolve) => setTimeout(resolve, 450));
    a.ws.send(JSON.stringify({ kind: "move", sequence: 2, action: { kind: "pass" } }));
    const { snapshot } = await b.next((m) => m.type === "snapshot" && m.snapshot.finished);
    assert.equal(
      snapshot.players.reduce((sum, p) => sum + p.cumulativeMs, 0),
      snapshot.finishedAt - snapshot.startedAt,
    );
    const replayResponse = await mf.dispatchFetch(`https://game.example/history/${id}/replay`, {
      headers: headers("a"),
    });
    assert.equal(replayResponse.status, 200);
    const compressed = Buffer.from(await replayResponse.arrayBuffer());
    const verified = await replay(compressed, async (hash) => {
      const response = await mf.dispatchFetch(
        `https://game.example/history/${id}/engines/${hash}`,
        { headers: headers("b") },
      );
      assert.equal(response.status, 200);
      return response.text();
    });
    assert.equal(verified.moves, 3);
    assert.equal(
      (
        await mf.dispatchFetch(`https://game.example/history/${id}/replay`, {
          headers: headers("c"),
        })
      ).status,
      404,
    );
    const initial = await (
      await mf.dispatchFetch(`https://game.example/history/${id}/initial`, {
        headers: headers("a"),
      })
    ).json();
    assert.ok(JSON.parse(initial.state).voids.length > 0);
    assert.ok(initial.map.shape);
    a.ws.close();
    b.ws.close();
    await mf.dispose();
    mf = runtime("false", persist);
    for (const actor of ["a", "b", "c"]) {
      const response = await mf.dispatchFetch("https://game.example/history", {
        headers: headers(actor),
      });
      assert.equal(response.status, 200);
      const { matches } = await response.json();
      assert.equal(matches.length, actor === "c" ? 0 : 1);
      if (matches.length) {
        assert.equal(matches[0].id, id);
        assert.deepEqual(
          matches[0].players.map((p) => p.cumulativeMs),
          snapshot.players.map((p) => p.cumulativeMs),
        );
        assert.equal(matches[0].cells, undefined);
      }
    }
    assert.equal(
      (await mf.dispatchFetch("https://game.example/history", { headers: headers("invalid") }))
        .status,
      401,
    );
  } finally {
    await mf.dispose();
    rmSync(persist, { recursive: true, force: true });
  }
});

test("a phone sends a game it is already in to a waiting TV with the sharing code", async () => {
  const mf = runtime();
  try {
    const created = await post(mf, "/matches", {
      map: "small",
      mode: "territory",
      bordering: false,
      turnBased: false,
      floodLimit: 3,
    });
    const { id } = await created.json();
    const pair = await (
      await mf.dispatchFetch("https://game.example/tv", {
        method: "POST",
        headers: { Origin: "null" },
      })
    ).json();
    const attach = (body) =>
      mf.dispatchFetch(`https://game.example/tv/${pair.id}/attach`, {
        method: "POST",
        headers: { Origin: "https://games.example", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    assert.equal((await attach({ claim: crypto.randomUUID(), code: id })).status, 409);
    assert.equal((await attach({ claim: pair.claim, code: "bad code" })).status, 400);
    assert.equal((await attach({ claim: pair.claim, code: crypto.randomUUID() })).status, 404);
    const attached = await attach({ claim: pair.claim, code: id });
    assert.equal(attached.status, 200);
    assert.equal((await attached.json()).id, id);
    assert.equal(
      (await attach({ claim: pair.claim, code: id })).status,
      409,
      "claims are single-use",
    );
    const { display } = await (
      await mf.dispatchFetch(`https://game.example/tv/${pair.id}`, {
        headers: { Origin: "null", Authorization: `TV ${pair.viewer}` },
      })
    ).json();
    assert.equal(display.id, id);
    const watched = await mf.dispatchFetch(`https://game.example/matches/${id}/watch`, {
      method: "POST",
      headers: { Origin: "null", Authorization: `Spectator ${display.capability}` },
    });
    assert.equal(watched.status, 200);
  } finally {
    await mf.dispose();
  }
});

for (const displayOrigin of ["https://games.example", "null"])
  test(`TV pairing is one-use and spectators cannot occupy seats or play (${displayOrigin})`, async () => {
    const mf = runtime();
    try {
      assert.equal(
        (
          await mf.dispatchFetch("https://game.example/matches", {
            method: "POST",
            headers: { Origin: "null" },
          })
        ).status,
        403,
      );
      const pairResponse = await mf.dispatchFetch("https://game.example/tv", {
        method: "POST",
        headers: { Origin: displayOrigin },
      });
      assert.equal(pairResponse.status, 201);
      assert.equal(pairResponse.headers.get("Access-Control-Allow-Origin"), displayOrigin);
      const pair = await pairResponse.json();
      const poll = (viewer) =>
        mf.dispatchFetch(`https://game.example/tv/${pair.id}`, {
          headers: { Origin: displayOrigin, Authorization: `TV ${viewer}` },
        });
      assert.equal((await poll("wrong")).status, 401);
      assert.equal((await (await poll(pair.viewer)).json()).display, undefined);
      const options = {
        map: "small",
        mode: "territory",
        bordering: false,
        turnBased: false,
        floodLimit: 3,
        tvPair: { id: pair.id, claim: pair.claim },
      };
      assert.equal(
        (
          await post(mf, "/matches", {
            ...options,
            tvPair: { id: pair.id, claim: crypto.randomUUID() },
          })
        ).status,
        409,
      );
      assert.equal((await post(mf, "/matches", options, "invalid")).status, 401);
      const created = await post(mf, "/matches", options);
      assert.equal(created.status, 201);
      const { id } = await created.json();
      assert.equal((await post(mf, "/matches", options)).status, 409);
      const { display } = await (await poll(pair.viewer)).json();
      assert.equal(display.id, id);
      const watch = (capability) =>
        mf.dispatchFetch(`https://game.example/matches/${id}/watch`, {
          method: "POST",
          headers: { Origin: displayOrigin, Authorization: `Spectator ${capability}` },
        });
      assert.equal((await watch("wrong")).status, 401);
      const { ticket } = await (await watch(display.capability)).json();
      const upgrade = () =>
        mf.dispatchFetch(`https://game.example/matches/${id}/socket?ticket=${ticket}`, {
          headers: { Origin: displayOrigin, Upgrade: "websocket" },
        });
      const response = await upgrade();
      assert.equal(response.status, 101);
      assert.equal((await upgrade()).status, 401);
      const tv = response.webSocket;
      const messages = [];
      tv.addEventListener("message", (e) => messages.push(JSON.parse(e.data)));
      tv.accept();
      const a = await connect(mf, id, "a", "Host");
      const b = await connect(mf, id, "b", "Guest");
      a.ws.send(JSON.stringify({ kind: "start" }));
      const snapshot = (await a.next((m) => m.type === "snapshot" && m.snapshot.started)).snapshot;
      assert.equal(snapshot.players.length, 2);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const viewed = messages.filter((m) => m.type === "snapshot").at(-1).snapshot;
      assert.equal(viewed.players.length, 2);
      assert.equal(viewed.started, true);
      assert.ok(viewed.cells.filter((c) => !c.revealed).every((c) => c.isVoid === undefined));
      const cell = snapshot.cells.findIndex((c) => !c.revealed);
      a.ws.send(JSON.stringify({ kind: "move", sequence: 1, action: { kind: "select", cell } }));
      const moved = (
        await a.next((m) => m.type === "snapshot" && m.snapshot.players[0].sequence === 1)
      ).snapshot;
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(
        messages.filter((m) => m.type === "snapshot").at(-1).snapshot.revision,
        moved.revision,
      );
      const closed = new Promise((resolve) =>
        tv.addEventListener("close", resolve, { once: true }),
      );
      tv.send(JSON.stringify({ kind: "move", sequence: 1, action: { kind: "select", cell: 0 } }));
      assert.equal((await closed).code, 1008);
      a.ws.close();
      b.ws.close();
    } finally {
      await mf.dispose();
    }
  });

for (const displayOrigin of ["https://games.example", "null"])
  test(`shared game spectators need no host pairing and reserve player capacity (${displayOrigin})`, async () => {
    const mf = runtime();
    const sockets = [];
    try {
      const created = await post(mf, "/matches", {
        map: "small",
        mode: "territory",
        bordering: false,
        turnBased: false,
        floodLimit: 3,
      });
      assert.equal(created.status, 201);
      const { id } = await created.json();
      const pair = (code) =>
        mf.dispatchFetch("https://game.example/pair", {
          method: "POST",
          headers: { Origin: displayOrigin },
          body: JSON.stringify({ code }),
        });
      assert.equal((await pair("NOEXIST")).status, 404);
      assert.equal((await pair(crypto.randomUUID())).status, 404);
      const grants = [];
      for (let i = 0; i < 5; i++) {
        const response = await pair(id);
        assert.equal(response.status, 200);
        grants.push(await response.json());
      }
      const watch = (g) =>
        mf.dispatchFetch(`https://game.example/matches/${id}/watch`, {
          method: "POST",
          headers: { Origin: displayOrigin, Authorization: `Spectator ${g.capability}` },
        });
      const open = async (g) => {
        const response = await watch(g);
        if (!response.ok) return response;
        const { ticket } = await response.json();
        return mf.dispatchFetch(`https://game.example/matches/${id}/socket?ticket=${ticket}`, {
          headers: { Origin: displayOrigin, Upgrade: "websocket" },
        });
      };
      for (const g of grants.slice(0, 4)) {
        const response = await open(g);
        assert.equal(response.status, 101);
        response.webSocket.accept();
        sockets.push(response.webSocket);
      }
      assert.equal((await open(grants[4])).status, 429);
      const reconnect = await open(grants[0]);
      assert.equal(reconnect.status, 101);
      reconnect.webSocket.accept();
      sockets.push(reconnect.webSocket);
      const a = await connect(mf, id, "a", "Host");
      const b = await connect(mf, id, "b", "Guest");
      sockets.push(a.ws, b.ws);
      a.ws.send(JSON.stringify({ kind: "start" }));
      const snapshot = (await a.next((m) => m.type === "snapshot" && m.snapshot.started)).snapshot;
      assert.equal(snapshot.players.length, 2);
      const closed = new Promise((resolve) =>
        reconnect.webSocket.addEventListener("close", resolve, { once: true }),
      );
      reconnect.webSocket.send(JSON.stringify({ kind: "start" }));
      assert.equal((await closed).code, 1008);
      const replacement = await open(grants[4]);
      assert.equal(replacement.status, 101);
      replacement.webSocket.accept();
      sockets.push(replacement.webSocket);
    } finally {
      for (const ws of sockets) ws.close();
      await mf.dispose();
    }
  });

test("public discovery is opt-in and disappears on start, with free players allowed", async () => {
  const mf = runtime();
  try {
    const options = {
      map: "small",
      mode: "territory",
      bordering: true,
      turnBased: true,
      floodLimit: 2,
    };
    const hidden = await (await post(mf, "/matches", options)).json();
    const created = await post(mf, "/matches", { ...options, public: true });
    assert.equal(created.status, 201);
    const { id, listed } = await created.json();
    assert.equal(listed, true);
    const discover = async () =>
      (
        await (
          await mf.dispatchFetch("https://game.example/open-games", {
            headers: { Origin: "https://games.example" },
          })
        ).json()
      ).games;
    let games = await discover();
    assert.ok(!games.some((room) => room.id === hidden.id));
    assert.equal(games.find((room) => room.id === id).options.map, "small");
    assert.equal(games.find((room) => room.id === id).players, 1);
    assert.equal((await post(mf, "/matches", { ...options, public: true }, "b")).status, 403);
    const host = await connect(mf, id, "a");
    const guest = await connect(mf, id, "b");
    host.ws.send(JSON.stringify({ kind: "start" }));
    await host.next((message) => message.type === "snapshot" && message.snapshot.started);
    games = await discover();
    assert.ok(!games.some((room) => room.id === id));
    host.ws.close();
    guest.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a signed-in TV hosts without a seat, from a packaged app or a browser", async () => {
  const mf = runtime();
  try {
    for (const from of [
      { Origin: "null", Authorization: TV_CREDENTIAL, "Content-Type": "application/json" },
      { Authorization: TV_CREDENTIAL, "Content-Type": "application/json" },
      headers("a"),
    ]) {
      const tv = from.Authorization === TV_CREDENTIAL;
      const send = (path, body) =>
        mf.dispatchFetch(`https://game.example${path}`, {
          method: "POST",
          headers: from,
          body: JSON.stringify(body),
        });
      if (from.Origin === "null") {
        // The engine asks before it sends a credential from a local file.
        const preflight = await mf.dispatchFetch("https://game.example/matches", {
          method: "OPTIONS",
          headers: { Origin: "null", "Access-Control-Request-Method": "POST" },
        });
        assert.equal(preflight.status, 200);
        assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "null");
      }
      // A TV's credential never takes a seat.
      if (tv) assert.equal((await send("/matches", territory)).status, 403);
      const created = await send("/matches", { ...territory, hostOnly: true });
      assert.equal(created.status, 201);
      const { id } = await created.json();
      if (tv) assert.equal((await send(`/matches/${id}/connect`, { name: "TV" })).status, 403);
      const screen = await hostSocket(mf, id, from);
      // The account that approved the TV still joins from a phone as a player.
      const a = await connect(mf, id, "a", "Asha");
      assert.equal((await post(mf, `/matches/${id}/connect`, { host: true }, "b")).status, 403);
      screen.ws.send(JSON.stringify({ kind: "start" }));
      // The refusal must land before Bela joins: with two players the same start would succeed.
      for (let waited = 0; !screen.errors.length && waited < 5000; waited += 10)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(screen.errors, ["Cannot start match"]);
      const b = await connect(mf, id, "b", "Bela");
      const lobby = (await b.next((m) => m.type === "snapshot")).snapshot;
      assert.equal(lobby.hosted, true);
      assert.equal(lobby.started, false);
      assert.deepEqual(
        lobby.players.map((p) => p.name),
        ["Asha", "Bela"],
      );
      screen.ws.send(JSON.stringify({ kind: "start" }));
      await a.next((m) => m.type === "snapshot" && m.snapshot.started);
      screen.ws.send(
        JSON.stringify({ kind: "move", sequence: 1, action: { kind: "select", cell: 0 } }),
      );
      await a.next((m) => m.type === "snapshot" && m.snapshot.started);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(screen.errors, ["Cannot start match", "Not a player"]);
      for (const socket of [screen, a, b]) socket.ws.close();
    }
  } finally {
    await mf.dispose();
  }
});

test("play again keeps the room, its players and code, and files each match in history", async () => {
  const mf = runtime();
  try {
    const { id } = await (await post(mf, "/matches", { ...territory, hostOnly: true })).json();
    const screen = await hostSocket(mf, id, headers("a"));
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Bela");
    b.ws.send(JSON.stringify({ kind: "again" }));
    assert.equal((await b.next((m) => m.type === "error")).error, "Cannot play again");
    screen.ws.send(JSON.stringify({ kind: "start" }));
    const first = await playOut(a, b, 0);
    assert.equal(first.players[0].score, 1);
    // A player asks; everyone connected returns to the lobby in the same seats.
    b.ws.send(JSON.stringify({ kind: "again" }));
    const lobby = (await a.next((m) => m.type === "snapshot" && m.snapshot.play === 1)).snapshot;
    assert.equal(lobby.started, false);
    assert.equal(lobby.finished, false);
    assert.deepEqual(
      lobby.players.map((p) => [p.name, p.score, p.sequence]),
      [
        ["Asha", 0, 0],
        ["Bela", 0, 0],
      ],
    );
    assert.ok(lobby.cells.every((c) => !c.revealed));
    screen.ws.send(JSON.stringify({ kind: "start" }));
    await playOut(a, b, 1);
    // The screen asks next; a player whose socket closed is not carried over.
    b.ws.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    screen.ws.send(JSON.stringify({ kind: "again" }));
    const third = (await a.next((m) => m.type === "snapshot" && m.snapshot.play === 2)).snapshot;
    assert.deepEqual(
      third.players.map((p) => p.name),
      ["Asha"],
    );
    // The same address still admits a new player.
    const c = await connect(mf, id, "c", "Chitra");
    assert.deepEqual(
      (await c.next((m) => m.type === "snapshot")).snapshot.players.map((p) => p.name),
      ["Asha", "Chitra"],
    );
    const { matches } = await (
      await mf.dispatchFetch("https://game.example/history", { headers: headers("b") })
    ).json();
    assert.equal(matches.length, 2);
    assert.equal(new Set(matches.map((m) => m.id)).size, 2);
    assert.ok(matches.some((m) => m.id === id));
    for (const match of matches) {
      const response = await mf.dispatchFetch(`https://game.example/history/${match.id}/replay`, {
        headers: headers("b"),
      });
      assert.equal(response.status, 200);
      const verified = await replay(Buffer.from(await response.arrayBuffer()), async (hash) =>
        (
          await mf.dispatchFetch(`https://game.example/history/${match.id}/engines/${hash}`, {
            headers: headers("a"),
          })
        ).text(),
      );
      assert.equal(verified.moves, 3);
    }
    for (const socket of [screen, a, c]) socket.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a finished match speaks its result and nothing else, until the room plays again", async () => {
  const mf = runtime();
  try {
    const { id } = await (await post(mf, "/matches", { ...territory, hostOnly: true })).json();
    const screen = await hostSocket(mf, id, headers("a"));
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Bela");
    const speak = (text) => post(mf, `/matches/${id}/speech`, { text, locale: "en" }, "a");
    screen.ws.send(JSON.stringify({ kind: "start" }));
    const final = await playOut(a, b, 0);
    assert.deepEqual(
      final.players.map((p) => p.score),
      [1, 0],
    );
    // The match is filed in history as it finishes; the result is called after that.
    const { matches } = await (
      await mf.dispatchFetch("https://game.example/history", { headers: headers("a") })
    ).json();
    assert.equal(matches.length, 1);
    assert.equal((await speak("Asha wins with 1 points.")).status, 200);
    assert.equal(mf.speechCalls(), 1);
    for (const text of ["Asha passes.", "Game on.", "Asha takes the lead.", "Arbitrary text"])
      assert.equal((await speak(text)).status, 400, text);
    assert.equal(mf.speechCalls(), 1);
    b.ws.send(JSON.stringify({ kind: "again" }));
    await a.next((m) => m.type === "snapshot" && m.snapshot.play === 1);
    assert.equal((await speak("Asha wins with 1 points.")).status, 400);
    for (const socket of [screen, a, b]) socket.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("cached commentary only reaches synthesis for an authorized host or display and valid game text", async () => {
  const mf = runtime();
  try {
    const { id } = await (await post(mf, "/matches", { ...territory, hostOnly: true })).json();
    const screen = await hostSocket(mf, id, headers("a"));
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Bela");
    const speak = (text, actor = "a") =>
      post(mf, `/matches/${id}/speech`, { text, locale: "en" }, actor);
    assert.equal((await speak("We're under way.")).status, 400);
    screen.ws.send(JSON.stringify({ kind: "start" }));
    await a.next((m) => m.type === "snapshot" && m.snapshot.started);
    assert.equal((await speak("We're under way.", "b")).status, 403);
    assert.equal((await speak("Arbitrary private text")).status, 400);
    assert.equal(mf.speechCalls(), 0);
    assert.equal((await speak("We're under way.")).status, 200);
    assert.equal(mf.speechCalls(), 1);
    const invalid = await mf.dispatchFetch(`https://game.example/matches/${id}/speech`, {
      method: "POST",
      headers: {
        Origin: "null",
        Authorization: "Spectator invalid",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: "We're under way.", locale: "en" }),
    });
    assert.equal(invalid.status, 401);
    assert.equal(mf.speechCalls(), 1);
    const paired = await post(mf, "/pair", { code: id });
    assert.equal(paired.status, 200);
    const display = await paired.json();
    const valid = await mf.dispatchFetch(`https://game.example/matches/${id}/speech`, {
      method: "POST",
      headers: {
        Origin: "null",
        Authorization: `Spectator ${display.capability}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: "Asha passes.", locale: "en" }),
    });
    assert.equal(valid.status, 200);
    assert.equal(mf.speechCalls(), 2);
    assert.equal((await speak("Unknown passes.")).status, 400);
    assert.equal(mf.speechCalls(), 2);
    for (const text of [
      "Game on.",
      "Tied for the lead: 8 points.",
      "Asha clears 8 cells and takes the lead.",
      "Big clear: Asha opens 8 cells.",
      "Tie for first: 8 points.",
    ]) {
      assert.equal((await speak(text)).status, 200, text);
    }
    assert.equal((await speak("Unknown clears 8 cells and takes the lead.")).status, 400);
    a.ws.close();
    b.ws.close();
    screen.ws.close();
  } finally {
    await mf.dispose();
  }
});

/** Resolves with the close event of a socket the server ends. */
const closed = (ws) => new Promise((resolve) => ws.addEventListener("close", resolve));

test("the first player removes another from the lobby for good; a listed word is no name", async () => {
  const mf = runtime();
  try {
    const { id } = await (await post(mf, "/matches", territory)).json();
    assert.equal((await post(mf, `/matches/${id}/connect`, { name: "shit" }, "b")).status, 400);
    assert.equal((await post(mf, `/matches/${id}/connect`, { name: "S.H.I.T" }, "b")).status, 400);
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Rude name");
    const c = await connect(mf, id, "c", "Cy");
    const lobby = (await a.next((m) => m.type === "snapshot" && m.snapshot.players.length === 3))
      .snapshot;
    const [first, rude] = lobby.players.map((p) => p.id);
    // A ticket the removed player had not used yet opens nothing afterwards.
    const spare = await (await post(mf, `/matches/${id}/connect`, {}, "b")).json();
    const gone = closed(b.ws);

    c.ws.send(JSON.stringify({ kind: "remove", player: rude }));
    assert.equal((await c.next((m) => m.type === "error")).error, "Cannot remove player");
    a.ws.send(JSON.stringify({ kind: "remove", player: first }));
    assert.equal((await a.next((m) => m.type === "error")).error, "Cannot remove player");
    a.ws.send(JSON.stringify({ kind: "remove", player: rude }));
    const after = (await c.next((m) => m.type === "snapshot" && m.snapshot.players.length === 2))
      .snapshot;
    assert.deepEqual(
      after.players.map((p) => p.name),
      ["Asha", "Cy"],
    );
    assert.deepEqual(await b.next((m) => m.type === "removed"), { type: "removed" });
    const event = await gone;
    assert.equal(event.code, 4003);
    assert.equal(event.reason, "Removed");
    const late = await mf.dispatchFetch(
      `https://game.example/matches/${id}/socket?ticket=${spare.ticket}`,
      { headers: { Origin: "https://games.example", Upgrade: "websocket" } },
    );
    assert.equal(late.status, 401);
    // Released clients stop on a refused connection and show its words.
    const refused = await post(mf, `/matches/${id}/connect`, { name: "Other name" }, "b");
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: "Removed from this game" });
    a.ws.close();
    c.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a player reports another by seat; mid-match removal keeps every seat where it was", async () => {
  const mf = runtime();
  try {
    const { id } = await (await post(mf, "/matches", territory)).json();
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Rude name");
    const c = await connect(mf, id, "c", "Cy");
    a.ws.send(JSON.stringify({ kind: "start" }));
    const started = (await c.next((m) => m.type === "snapshot" && m.snapshot.started)).snapshot;
    const [first, rude, third] = started.players.map((p) => p.id);

    c.ws.send(JSON.stringify({ kind: "report", player: rude }));
    assert.deepEqual(await c.next((m) => m.type === "reported"), {
      type: "reported",
      player: rude,
    });
    const [{ id: report, ...sent }] = mf.reports();
    assert.match(report, /^[0-9a-f-]{36}$/);
    assert.deepEqual(sent, {
      game: "avoidant",
      room: id,
      seat: "2",
      name: "Rude name",
      reported: rude,
      reporter: third,
    });
    // Nobody reports themselves or someone who is not in the room.
    for (const player of [third, crypto.randomUUID()]) {
      c.ws.send(JSON.stringify({ kind: "report", player }));
      assert.equal((await c.next((m) => m.type === "error")).error, "Cannot report player");
    }
    assert.equal(mf.reports().length, 1);

    a.ws.send(JSON.stringify({ kind: "remove", player: rude }));
    const after = (
      await c.next((m) => m.type === "snapshot" && m.snapshot.players[1].removed === true)
    ).snapshot;
    assert.deepEqual(
      after.players.map((p) => [p.id, p.name]),
      [
        [first, "Asha"],
        [rude, ""],
        [third, "Cy"],
      ],
    );
    // Their screen is told at once, and gets nothing after that.
    assert.deepEqual(await b.next((m) => m.type === "removed"), { type: "removed" });
    assert.equal((await post(mf, `/matches/${id}/connect`, {}, "b")).status, 409);
    // A removed seat cannot be reported: it shows no name.
    c.ws.send(JSON.stringify({ kind: "report", player: rude }));
    assert.equal((await c.next((m) => m.type === "error")).error, "Cannot report player");
    a.ws.close();
    c.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a TV that hosts without a seat removes and reports as its account", async () => {
  const mf = runtime();
  try {
    const from = { Authorization: TV_CREDENTIAL, "Content-Type": "application/json" };
    const created = await mf.dispatchFetch("https://game.example/matches", {
      method: "POST",
      headers: from,
      body: JSON.stringify({ ...territory, hostOnly: true }),
    });
    const { id } = await created.json();
    const tv = await hostSocket(mf, id, from);
    const b = await connect(mf, id, "b", "Rude name");
    const c = await connect(mf, id, "c", "Cy");
    const [rude] = (
      await c.next((m) => m.type === "snapshot" && m.snapshot.players.length === 2)
    ).snapshot.players.map((p) => p.id);
    tv.ws.send(JSON.stringify({ kind: "report", player: rude }));
    tv.ws.send(JSON.stringify({ kind: "remove", player: rude }));
    await c.next((m) => m.type === "snapshot" && m.snapshot.players.length === 1);
    // The report was taken before the removal and is recorded once the room's lock is free.
    for (let waited = 0; !mf.reports().length && waited < 5000; waited += 10)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(tv.errors, []);
    assert.equal(mf.reports().length, 1);
    assert.match(mf.reports()[0].reporter, /^[0-9a-f-]{36}$/);
    assert.notEqual(mf.reports()[0].reporter, rude);
    b.ws.close();
    c.ws.close();
    tv.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a player blocks another, which removes nobody; the host's block removes for good", async () => {
  const mf = runtime();
  try {
    const { id } = await (await post(mf, "/matches", territory)).json();
    const a = await connect(mf, id, "a", "Asha");
    const b = await connect(mf, id, "b", "Rude name");
    const c = await connect(mf, id, "c", "Cy");
    const lobby = (await a.next((m) => m.type === "snapshot" && m.snapshot.players.length === 3))
      .snapshot;
    const [first, rude, third] = lobby.players.map((p) => p.id);

    c.ws.send(JSON.stringify({ kind: "block", player: rude }));
    assert.deepEqual(await c.next((m) => m.type === "blocked"), { type: "blocked", player: rude });
    assert.deepEqual(mf.blocks(), [
      { game: "avoidant", name: "Rude name", blocked: rude, blocker: third },
    ]);
    // Nobody blocks themselves or someone who is not in the room.
    for (const player of [third, crypto.randomUUID()]) {
      c.ws.send(JSON.stringify({ kind: "block", player }));
      assert.equal((await c.next((m) => m.type === "error")).error, "Cannot block player");
    }
    assert.equal(mf.blocks().length, 1);

    // A block the Accounts service did not take removes nobody, whoever sent it.
    mf.safety.block = false;
    for (const from of [c, a]) {
      from.ws.send(JSON.stringify({ kind: "block", player: rude }));
      assert.equal(
        (await from.next((m) => m.type === "error")).error,
        "Block not recorded; try again",
      );
    }
    assert.equal(mf.blocks().length, 1);
    // The blocked player is still seated: reconnecting takes the same seat.
    const again = await connect(mf, id, "b", "Rude name");
    assert.deepEqual(
      (await again.next((m) => m.type === "snapshot")).snapshot.players.map((p) => p.id),
      [first, rude, third],
    );

    mf.safety.block = true;
    a.ws.send(JSON.stringify({ kind: "block", player: rude }));
    assert.deepEqual(await a.next((m) => m.type === "blocked"), { type: "blocked", player: rude });
    assert.deepEqual(mf.blocks()[1], {
      game: "avoidant",
      name: "Rude name",
      blocked: rude,
      blocker: first,
    });
    const after = (await c.next((m) => m.type === "snapshot" && m.snapshot.players.length === 2))
      .snapshot;
    assert.deepEqual(
      after.players.map((p) => p.name),
      ["Asha", "Cy"],
    );
    // Every screen of theirs is told.
    for (const screen of [b, again])
      assert.deepEqual(await screen.next((m) => m.type === "removed"), { type: "removed" });
    const refused = await post(mf, `/matches/${id}/connect`, { name: "Other name" }, "b");
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: "Removed from this game" });
    a.ws.close();
    c.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a TV that hosts without a seat blocks as its account, which removes the player", async () => {
  const mf = runtime();
  try {
    const from = { Authorization: TV_CREDENTIAL, "Content-Type": "application/json" };
    const created = await mf.dispatchFetch("https://game.example/matches", {
      method: "POST",
      headers: from,
      body: JSON.stringify({ ...territory, hostOnly: true }),
    });
    const { id } = await created.json();
    const tv = await hostSocket(mf, id, from);
    const b = await connect(mf, id, "b");
    const c = await connect(mf, id, "c", "Cy");
    const [rude] = (
      await c.next((m) => m.type === "snapshot" && m.snapshot.players.length === 2)
    ).snapshot.players.map((p) => p.id);
    tv.ws.send(JSON.stringify({ kind: "block", player: rude }));
    await c.next((m) => m.type === "snapshot" && m.snapshot.players.length === 1);
    assert.deepEqual(await b.next((m) => m.type === "removed"), { type: "removed" });
    assert.deepEqual(tv.errors, []);
    // A player who typed no name is named by seat, and the TV's account is the blocker.
    const [{ blocker, ...sent }] = mf.blocks();
    assert.deepEqual(sent, { game: "avoidant", name: "Player 1", blocked: rude });
    assert.match(blocker, /^[0-9a-f-]{36}$/);
    assert.notEqual(blocker, rude);
    c.ws.close();
    tv.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a blocked or banned account is not seated; a check that fails seats nobody", async () => {
  const mf = runtime();
  try {
    // The stand-in holds blocks as pairs, in the order blocker then blocked, and bans.
    const pairs = [];
    const banned = [];
    mf.safety.admit = ({ account, others }) =>
      Response.json({
        refusal: banned.includes(account)
          ? "banned"
          : pairs.some(
                (pair) => pair.includes(account) && others.some((other) => pair.includes(other)),
              )
            ? "blocked"
            : null,
      });
    const [first, second, third] = ["a", "b", "c"].map(actorId);
    const { id } = await (await post(mf, "/matches", territory)).json();
    // Making a match asks about the account alone.
    assert.deepEqual(mf.admits(), [{ account: first, others: [] }]);
    const a = await connect(mf, id, "a", "Asha");
    const c = await connect(mf, id, "c", "Cy");
    await a.next((m) => m.type === "snapshot" && m.snapshot.players.length === 2);
    // Its maker was seated with it, and is not asked about again.
    assert.deepEqual(mf.admits().slice(1), [{ account: third, others: [first] }]);

    // Either direction refuses, against any seated account, without saying who blocked whom.
    for (const pair of [
      [first, second],
      [second, first],
      [third, second],
      [second, third],
    ]) {
      pairs.splice(0, pairs.length, pair);
      const refused = await post(mf, `/matches/${id}/connect`, { name: "Bo" }, "b");
      assert.equal(refused.status, 403);
      assert.deepEqual(await refused.json(), { error: "You can't join this game" });
      assert.deepEqual(mf.admits().at(-1), { account: second, others: [first, third] });
    }
    // A block between accounts that are not here refuses nobody.
    pairs.splice(0, pairs.length, [second, crypto.randomUUID()]);
    const b = await connect(mf, id, "b", "Bo");
    assert.deepEqual(
      (
        await a.next((m) => m.type === "snapshot" && m.snapshot.players.length === 3)
      ).snapshot.players.map((p) => p.id),
      [first, third, second],
    );
    pairs.length = 0;
    a.ws.close();
    b.ws.close();
    c.ws.close();

    // A ban refuses joining and making a match.
    const other = (await (await post(mf, "/matches", territory)).json()).id;
    banned.push(second, first);
    const join = await post(mf, `/matches/${other}/connect`, { name: "Bo" }, "b");
    assert.equal(join.status, 403);
    assert.deepEqual(await join.json(), { error: "This account can't play with others" });
    const make = await post(mf, "/matches", territory);
    assert.equal(make.status, 403);
    assert.deepEqual(await make.json(), { error: "This account can't play with others" });
    banned.length = 0;

    // No answer: nobody is seated and no match is made, and both may be asked again.
    mf.safety.admit = () => new Response(null, { status: 503 });
    for (const [path, body, actor] of [
      [`/matches/${other}/connect`, { name: "Bo" }, "b"],
      ["/matches", territory, "a"],
    ]) {
      const unchecked = await post(mf, path, body, actor);
      assert.equal(unchecked.status, 503);
      assert.deepEqual(await unchecked.json(), { error: "Try again" });
    }
    // An account already seated reconnects without a check.
    const asked = mf.admits().length;
    const back = await connect(mf, id, "b", "Bo");
    assert.equal(mf.admits().length, asked);
    back.ws.close();
    mf.safety.admit = () => Response.json({ refusal: null });
    const seated = await connect(mf, other, "b", "Bo");
    assert.deepEqual(
      (await seated.next((m) => m.type === "snapshot")).snapshot.players.map((p) => p.id),
      [first, second],
    );
    seated.ws.close();
  } finally {
    await mf.dispose();
  }
});

test("a seatless host counts at admission and reconnects unchecked; an answer for a changed room is asked again", async () => {
  const mf = runtime();
  try {
    const from = { Authorization: TV_CREDENTIAL, "Content-Type": "application/json" };
    const created = await mf.dispatchFetch("https://game.example/matches", {
      method: "POST",
      headers: from,
      body: JSON.stringify({ ...territory, hostOnly: true }),
    });
    const { id } = await created.json();
    const host = actorId("a");
    assert.deepEqual(mf.admits(), [{ account: host, others: [] }]);
    // The first answer about one account waits until the test lets it go.
    let release;
    const held = new Promise((resolve) => (release = resolve));
    let slow;
    mf.safety.admit = async ({ account }) => {
      if (slow === undefined) {
        slow = account;
        await held;
      }
      return Response.json({ refusal: null });
    };
    const joining = post(mf, `/matches/${id}/connect`, { name: "Bo" }, "b");
    for (let waited = 0; slow === undefined && waited < 5000; waited += 10)
      await new Promise((resolve) => setTimeout(resolve, 10));
    // The room is not locked while it waits: another player is seated meanwhile.
    const c = await connect(mf, id, "c", "Cy");
    const third = actorId("c");
    release();
    assert.equal((await joining).status, 200);
    assert.deepEqual(
      mf.admits().filter((asked) => asked.account === slow),
      [
        { account: slow, others: [host] },
        { account: slow, others: [host, third] },
      ],
    );
    // The hosting screen made the room: its return is not checked.
    mf.safety.admit = () => new Response(null, { status: 503 });
    const tv = await hostSocket(mf, id, from);
    tv.ws.close();
    c.ws.close();
  } finally {
    await mf.dispose();
  }
});
