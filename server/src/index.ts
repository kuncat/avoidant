import { gameSpeech, type SpeechService } from "../../../kuncat.com/speech/service";
import { commentaryAllowed } from "./speech";
import { inputBody } from "../../../kuncat.com/multiplayer/room/body";
import { directory, openGames, publish, metric } from "../../../kuncat.com/multiplayer/server";
import { authorizePlayer, type GameAccess } from "../../../kuncat.com/multiplayer/room/access";
import { nameAllowed } from "../../../kuncat.com/multiplayer/room/names";
import {
  REFUSAL_WORDS,
  UNCHECKED,
  playRefusal,
  recordBlock,
  recordReport,
} from "../../../kuncat.com/multiplayer/room/safety";
/** Released: any account joins; hosting needs the Games subscription. */
const AVOIDANT_ACCESS: GameAccess = {
  game: "Avoidant",
  join: null,
  host: "games:host",
  hostDenied: "Games subscription required to host",
};
import { DurableObject } from "cloudflare:workers";
import { saveHistory, listHistory, getHistory, type HistoryEnv } from "./history";
import { engineHash, engineBundle } from "../rules/replay-engine";
import catalog from "./catalog.json";
import { rules, type Result, type Snapshot } from "./rules";

interface Env extends HistoryEnv {
  SPEECH?: SpeechService;
  /** The Accounts service's private player-safety entrypoint: whether an account may be
   * seated, and recording a block or a report. */
  PLAYER_SAFETY: Fetcher;
  MATCHES: DurableObjectNamespace<MatchRoom>;
  INVITATIONS?: {
    registerTV(session: string, claim: string, expires: number): Promise<{ url: string }>;
    retire(session: string): Promise<void>;
    register(
      session: string,
      preview?: { map: string; mode: "collaborative" | "territory"; bordering: boolean },
    ): Promise<{ code: string; url: string }>;
    resolve(code: string): Promise<{ session: string } | null>;
  };
  ALLOWED_ORIGINS: string;
  /** Origins a packaged TV app sends (`null`, its file address), admitted on display routes only. */
  PACKAGED_TV_ORIGINS: string;
  ACCOUNT_API: string;
}
interface TVPair {
  claim: string;
  viewer: string;
  expires: number;
  display?: { id: string; capability: string; invitationUrl?: string };
}
interface Saved {
  public?: boolean;
  spectator?: string;
  displays?: { capability: string; expires: number }[];
  state: string;
  snapshot: Snapshot;
  map: keyof typeof catalog;
  created: number;
  id?: string;
  /** The seatless screen that created the room, as `host:<account>`. */
  host?: string;
  /** The history record of the match in play, once the room has been played again. */
  history?: string;
  archived?: boolean;
  initial?: { format: 1; state: string; map: unknown; engine: string };
  eventCount?: number;
  engines?: string[];
  replayKey?: string;
  replaySha256?: string;
  cleanupAt?: number;
}
interface Attachment {
  readOnly?: boolean;
  actor: string;
  expires: number;
  window: number;
  messages: number;
}
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
/** How long a lobby waits for its start, and a finished room for another match. */
const LOBBY_MS = 10 * 60_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

async function boundedBody(request: Request, limit: number): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const started = Date.now();
    const origin = request.headers.get("Origin") ?? "";
    if (!env.PACKAGED_TV_ORIGINS)
      return json({ error: "PACKAGED_TV_ORIGINS is not configured" }, 503);
    // A packaged TV app is a local file: its engine sends `null`, its file address, or no
    // Origin at all, by request kind. Only capability-authenticated display endpoints (and
    // initial pairing) accept these; account/player APIs do not.
    const displayPath = new URL(request.url).pathname;
    const packagedDisplay =
      (origin === "" || env.PACKAGED_TV_ORIGINS.split(",").includes(origin)) &&
      (displayPath === "/pair" ||
        /^\/tv(?:\/[a-f0-9-]{36})?$/.test(displayPath) ||
        /^\/matches\/[a-f0-9-]{36}\/(watch|socket|speech)$/.test(displayPath));
    // A signed-in TV hosts with its device credential, which the account service verifies. Its
    // engine first asks without one (a preflight), then sends `null` or no Origin.
    const tvCredential = (request.headers.get("Authorization") ?? "").startsWith("TV ");
    const packagedHost =
      ["", "null"].includes(origin) &&
      env.PACKAGED_TV_ORIGINS.split(",").includes("null") &&
      (displayPath === "/matches" ||
        /^\/matches\/[a-f0-9-]{36}\/(connect|speech)$/.test(displayPath)) &&
      (request.method === "OPTIONS" || (request.method === "POST" && tvCredential));
    if (!packagedDisplay && !packagedHost && !env.ALLOWED_ORIGINS.split(",").includes(origin))
      return json({ error: "Origin not allowed" }, 403);
    const cors = {
      ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      Vary: "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const reply = (data: unknown, status = 200) => {
      metric(
        "avoidant",
        "request.duration_ms",
        Date.now() - started,
        `${Math.floor(status / 100)}xx`,
      );
      return Response.json(data, { status, headers: { ...cors, "Cache-Control": "no-store" } });
    };
    let response: Response;
    try {
      const url = new URL(request.url);
      if (url.pathname === "/open-games" && request.method === "GET") {
        const quota = await env.MATCHES.get(
          env.MATCHES.idFromName(`discovery:${request.headers.get("CF-Connecting-IP") ?? origin}`),
        ).fetch(new Request("https://internal/discovery-quota"));
        if (!quota.ok) return reply({ error: "Try again later" }, 429);
        const started = Date.now();
        const games = await openGames(
          env.MATCHES.get(env.MATCHES.idFromName("public-directory")),
          (id) => env.MATCHES.get(env.MATCHES.idFromName(id)),
        );
        metric("avoidant", "discovery.duration_ms", Date.now() - started);
        metric("avoidant", "discovery.results", games.length);
        return reply({ games });
      }
      if (url.pathname === "/pair" && request.method === "POST") {
        const quota = await env.MATCHES.get(
          env.MATCHES.idFromName(
            `watch-quota:${request.headers.get("CF-Connecting-IP") ?? origin}`,
          ),
        ).fetch(new Request("https://internal/quota", { method: "POST" }));
        if (!quota.ok) return reply({ error: "Too many sharing code attempts" }, 429);
        const raw = await boundedBody(request, 1024);
        if (raw === null) return reply({ error: "Request too large" }, 413);
        const input = JSON.parse(raw || "{}");
        if (
          typeof input.code !== "string" ||
          (!/^[A-Z]{4,32}$/.test(input.code) && !uuid.test(input.code))
        )
          return reply({ error: "Invalid sharing code" }, 400);
        const resolved = uuid.test(input.code)
          ? { session: input.code }
          : await env.INVITATIONS?.resolve(input.code);
        if (!resolved) return reply({ error: "Game not found or expired" }, 404);
        const granted = await env.MATCHES.get(env.MATCHES.idFromName(resolved.session)).fetch(
          new Request("https://internal/display-share", { method: "POST" }),
        );
        return reply(await granted.json(), granted.status);
      }
      const tv = /^\/tv\/([a-f0-9-]{36})$/.exec(url.pathname);
      // A phone already in a game sends it to a waiting TV: the TV's QR claim plus the game's
      // own sharing code, so the game keeps one code and needs no host action.
      const attach = /^\/tv\/([a-f0-9-]{36})\/attach$/.exec(url.pathname);
      if (attach && request.method === "POST") {
        const quota = await env.MATCHES.get(
          env.MATCHES.idFromName(
            `watch-quota:${request.headers.get("CF-Connecting-IP") ?? origin}`,
          ),
        ).fetch(new Request("https://internal/quota", { method: "POST" }));
        if (!quota.ok) return reply({ error: "Too many sharing code attempts" }, 429);
        const raw = await boundedBody(request, 1024);
        if (raw === null) return reply({ error: "Request too large" }, 413);
        const input = JSON.parse(raw || "{}");
        if (
          !uuid.test(attach[1]) ||
          typeof input.claim !== "string" ||
          !uuid.test(input.claim) ||
          typeof input.code !== "string" ||
          (!/^[A-Z]{4,32}$/.test(input.code) && !uuid.test(input.code))
        )
          return reply({ error: "Invalid TV pairing" }, 400);
        const pair = env.MATCHES.get(env.MATCHES.idFromName(`tv:${attach[1]}`));
        const valid = await pair.fetch(
          new Request("https://internal/tv-validate", {
            method: "POST",
            body: JSON.stringify({ claim: input.claim }),
          }),
        );
        if (!valid.ok) return reply({ error: "TV pairing expired or already used" }, 409);
        const resolved = uuid.test(input.code)
          ? { session: input.code }
          : await env.INVITATIONS?.resolve(input.code);
        if (!resolved) return reply({ error: "Game not found or expired" }, 404);
        const granted = await env.MATCHES.get(env.MATCHES.idFromName(resolved.session)).fetch(
          new Request("https://internal/display-share", { method: "POST" }),
        );
        if (!granted.ok) return reply(await granted.json(), granted.status);
        const display = (await granted.json()) as { id: string; capability: string };
        const invitation = await env.INVITATIONS?.register(display.id).catch(() => undefined);
        const attached = await pair.fetch(
          new Request("https://internal/tv-attach", {
            method: "POST",
            body: JSON.stringify({
              claim: input.claim,
              display: { ...display, invitationUrl: invitation?.url },
            }),
          }),
        );
        if (!attached.ok) return reply({ error: "TV pairing expired or already used" }, 409);
        return reply({ ok: true, id: display.id });
      }
      if (url.pathname === "/tv" && request.method === "POST") {
        const quota = await env.MATCHES.get(
          env.MATCHES.idFromName(`tv-quota:${request.headers.get("CF-Connecting-IP") ?? origin}`),
        ).fetch(new Request("https://internal/quota", { method: "POST" }));
        if (!quota.ok) return reply({ error: "Too many pairing requests" }, 429);
        const id = crypto.randomUUID();
        const paired = await env.MATCHES.get(env.MATCHES.idFromName(`tv:${id}`)).fetch(
          new Request("https://internal/tv-create", { method: "POST" }),
        );
        const pair = (await paired.json()) as TVPair;
        if (!paired.ok) return reply(pair, paired.status);
        const invitation = await env.INVITATIONS?.registerTV(id, pair.claim, pair.expires);
        return reply({ id, ...pair, invitationUrl: invitation?.url }, paired.status);
      }
      if (tv && uuid.test(tv[1]) && request.method === "GET") {
        const paired = await env.MATCHES.get(env.MATCHES.idFromName(`tv:${tv[1]}`)).fetch(
          new Request("https://internal/tv-poll", {
            headers: { Authorization: request.headers.get("Authorization") ?? "" },
          }),
        );
        return reply(await paired.json(), paired.status);
      }
      const historyPath =
        /^\/history\/([a-f0-9-]{36})\/(replay|initial|engines\/([a-f0-9]{64}))$/.exec(url.pathname);
      const match = /^\/matches\/([^/]+)(?:\/(connect|socket|watch|speech))?$/.exec(url.pathname);
      if (match && match[2] === "connect" && /^[A-Za-z]{4,32}$/.test(match[1])) {
        const resolved = await env.INVITATIONS?.resolve(match[1].toUpperCase());
        if (!resolved) return reply({ error: "Invitation not found" }, 404);
        match[1] = resolved.session;
      }
      if (match && uuid.test(match[1]) && match[2] === "socket" && request.method === "GET") {
        // The room consumes a short-lived single-use ticket; never put bearer tokens in URLs.
        return await env.MATCHES.get(env.MATCHES.idFromName(match[1])).fetch(request);
      }
      if (match && uuid.test(match[1]) && match[2] === "speech" && request.method === "POST") {
        const input = await inputBody(request);
        const authorization = request.headers.get("Authorization") ?? "";
        let actor: string | undefined;
        if (!authorization.startsWith("Spectator ")) {
          const access = await authorizePlayer(
            request,
            packagedHost ? { ...env, ALLOWED_ORIGINS: `${env.ALLOWED_ORIGINS},null` } : env,
            "host",
            Date.now(),
            AVOIDANT_ACCESS,
          );
          if (!("account" in access)) return reply({ error: access.error }, access.status);
          actor = access.account.id;
        }
        const granted = await env.MATCHES.get(env.MATCHES.idFromName(match[1])).fetch(
          new Request("https://internal/speech", {
            method: "POST",
            headers: { Authorization: authorization },
            body: JSON.stringify({ actor, input }),
          }),
        );
        if (!granted.ok) return reply(await granted.json(), granted.status);
        // Reuse the discovery request quota, separately keyed so speech cannot block play.
        const quota = await env.MATCHES.get(env.MATCHES.idFromName(`speech:${match[1]}`)).fetch(
          new Request("https://internal/discovery-quota"),
        );
        if (!quota.ok) return reply({ error: "Speech request quota reached" }, 429);
        const audio = await gameSpeech(env.SPEECH, {
          game: "avoidant",
          text: input.text as string,
          locale: input.locale as string,
        });
        return reply(await audio.json(), audio.status);
      }
      if (match && uuid.test(match[1]) && match[2] === "watch" && request.method === "POST") {
        const watched = await env.MATCHES.get(env.MATCHES.idFromName(match[1])).fetch(
          new Request("https://internal/watch", {
            method: "POST",
            headers: { Authorization: request.headers.get("Authorization") ?? "" },
          }),
        );
        return reply(await watched.json(), watched.status);
      }
      if (
        !(
          request.method === "GET" &&
          (url.pathname === "/history" || (historyPath && uuid.test(historyPath[1])))
        ) &&
        (request.method !== "POST" ||
          (url.pathname !== "/matches" &&
            !(match && uuid.test(match[1]) && match[2] === "connect")))
      )
        return reply({ error: "Not found" }, 404);
      const access = await authorizePlayer(
        request,
        packagedHost ? { ...env, ALLOWED_ORIGINS: `${env.ALLOWED_ORIGINS},null` } : env,
        "play",
        Date.now(),
        AVOIDANT_ACCESS,
      );
      if (!("account" in access)) return reply({ error: access.error }, access.status);
      const account = access.account;
      if (url.pathname === "/history" || historyPath) {
        try {
          if (!historyPath)
            return reply(await listHistory(env, account.id, url.searchParams.get("cursor")));
          const record = await getHistory(env, account.id, historyPath[1]);
          if (!record) return reply({ error: "Match not found" }, 404);
          if (historyPath[2] === "initial") return reply(record.initial);
          const key = historyPath[3]
            ? record.engines.includes(historyPath[3])
              ? `engines/${historyPath[3]}.json`
              : null
            : record.replayKey;
          if (!key) return reply({ error: "Replay not available" }, 404);
          const object = await env.REPLAYS.get(key);
          if (!object) return reply({ error: "Replay unavailable" }, 503);
          return new Response(object.body, {
            headers: {
              ...cors,
              "Cache-Control": "private, no-store",
              "Content-Type": historyPath[3] ? "application/json" : "application/gzip",
              ...(historyPath[3]
                ? {}
                : {
                    "X-Replay-SHA256": record.replaySha256,
                    "Access-Control-Expose-Headers": "X-Replay-SHA256",
                  }),
              "Content-Disposition": `attachment; filename="${historyPath[3] ?? historyPath[1]}.${historyPath[3] ? "json" : "ndjson.gz"}"`,
            },
          });
        } catch {
          return reply({ error: "History unavailable" }, 503);
        }
      }
      if (url.pathname === "/matches" && !account.capabilities.includes("games:host"))
        return reply({ error: "Games subscription required to host" }, 403);
      const quota = await env.MATCHES.get(env.MATCHES.idFromName(`quota:${account.id}`)).fetch(
        new Request("https://internal/quota", { method: "POST" }),
      );
      if (!quota.ok) return reply({ error: "Too many lobby requests" }, 429);
      if (url.pathname === "/matches") {
        const raw = await boundedBody(request, 2048);
        if (raw === null) return reply({ error: "Request too large" }, 413);
        const input = JSON.parse(raw);
        if (
          (input.matchMinutes !== undefined &&
            (!Number.isInteger(input.matchMinutes) ||
              input.matchMinutes < 1 ||
              input.matchMinutes > 1440)) ||
          (input.turnSeconds !== undefined &&
            input.turnSeconds !== null &&
            (!Number.isInteger(input.turnSeconds) ||
              input.turnSeconds < 1 ||
              input.turnSeconds > 86400)) ||
          !Object.hasOwn(catalog, input.map) ||
          !["collaborative", "territory"].includes(input.mode) ||
          typeof input.bordering !== "boolean" ||
          typeof input.turnBased !== "boolean" ||
          (input.hostOnly !== undefined && typeof input.hostOnly !== "boolean") ||
          !(
            input.floodLimit === null ||
            (Number.isSafeInteger(input.floodLimit) &&
              input.floodLimit >= 0 &&
              input.floodLimit <= 4096)
          )
        )
          return reply({ error: "Invalid match options" }, 400);
        if (tvCredential && input.hostOnly !== true)
          return reply({ error: "A TV hosts without a seat" }, 403);
        if (input.tvPair) {
          if (!uuid.test(input.tvPair.id) || !uuid.test(input.tvPair.claim))
            return reply({ error: "Invalid TV pairing" }, 400);
          const valid = await env.MATCHES.get(
            env.MATCHES.idFromName(`tv:${input.tvPair.id}`),
          ).fetch(
            new Request("https://internal/tv-validate", {
              method: "POST",
              body: JSON.stringify({ claim: input.tvPair.claim }),
            }),
          );
          if (!valid.ok) return reply({ error: "TV pairing expired or already used" }, 409);
        }
        // An account the owner banned makes no match; no answer makes none either.
        let refusal;
        try {
          refusal = await playRefusal(env.PLAYER_SAFETY, account.id, []);
        } catch {
          return reply({ error: UNCHECKED }, 503);
        }
        if (refusal) return reply({ error: REFUSAL_WORDS[refusal] }, 403);
        const id = crypto.randomUUID();
        response = await env.MATCHES.get(env.MATCHES.idFromName(id)).fetch(
          new Request("https://internal/create", {
            method: "POST",
            body: JSON.stringify({
              ...input,
              actor: input.hostOnly ? `host:${account.id}` : account.id,
              id,
            }),
          }),
        );
        if (response.ok) {
          const created = (await response.json()) as { capability: string };
          const invitation = await env.INVITATIONS?.register(id, {
            map: input.map,
            mode: input.mode,
            bordering: input.bordering,
          });
          if (input.tvPair) {
            const attached = await env.MATCHES.get(
              env.MATCHES.idFromName(`tv:${input.tvPair.id}`),
            ).fetch(
              new Request("https://internal/tv-attach", {
                method: "POST",
                body: JSON.stringify({
                  claim: input.tvPair.claim,
                  display: { id, capability: created.capability, invitationUrl: invitation?.url },
                }),
              }),
            );
            if (!attached.ok)
              return reply({ error: "TV pairing expired or already used; try again" }, 409);
          }
          const listed =
            input.public === true &&
            (await publish(
              env.MATCHES.get(env.MATCHES.idFromName("public-directory")),
              id,
              Date.now() + 600000,
            ));
          metric(
            "avoidant",
            "room.created",
            1,
            listed ? "public" : input.public === true ? "unlisted" : "private",
          );
          response = reply(
            { id, listed, code: invitation?.code, invitationUrl: invitation?.url },
            201,
          );
        }
      } else {
        const raw = await boundedBody(request, 2048);
        if (raw === null) return reply({ error: "Request too large" }, 413);
        const input = raw ? JSON.parse(raw) : {};
        if (
          input.name !== undefined &&
          (typeof input.name !== "string" ||
            !input.name.trim() ||
            [...input.name.trim()].length > 32 ||
            // eslint-disable-next-line no-control-regex -- Player names must exclude control characters.
            /[\u0000-\u001f\u007f-\u009f]/u.test(input.name) ||
            !nameAllowed(input.name))
        )
          return reply({ error: "Invalid player name" }, 400);
        if (input.host !== undefined && typeof input.host !== "boolean")
          return reply({ error: "Invalid host request" }, 400);
        if (tvCredential && input.host !== true)
          return reply({ error: "A TV hosts without a seat" }, 403);
        // Whether a new account may be seated is asked here, never inside the room's lock:
        // waiting on another service there held every other request. The room can change
        // meanwhile, so an answer counts only for the accounts it was asked about.
        const room = env.MATCHES.get(env.MATCHES.idFromName(match![1]));
        let admitted: string[] | undefined;
        while (true) {
          response = await room.fetch(
            new Request("https://internal/connect", {
              method: "POST",
              body: JSON.stringify({
                actor: input.host ? `host:${account.id}` : account.id,
                host: input.host === true,
                authExpires: account.expiresAt,
                name: input.name,
                admitted,
              }),
            }),
          );
          if (response.status !== 428) break;
          const { others } = (await response.json()) as { others: string[] };
          let refusal;
          try {
            refusal = await playRefusal(env.PLAYER_SAFETY, account.id, others);
          } catch {
            metric("avoidant", "room.join", 1, "unchecked");
            return reply({ error: UNCHECKED }, 503);
          }
          if (refusal) {
            metric("avoidant", "room.join", 1, refusal);
            return reply({ error: REFUSAL_WORDS[refusal] }, 403);
          }
          admitted = others;
        }
        if (response.ok) {
          const data = (await response.json()) as {
            ticket: string;
            preview: { map: string; mode: "collaborative" | "territory"; bordering: boolean };
          };
          const invitation = await env.INVITATIONS?.register(match![1], data.preview);
          response = reply({ ...data, id: match![1], invitationUrl: invitation?.url });
        }
      }
    } catch {
      response = reply({ error: "Request could not be completed" }, 400);
    }
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  },
} satisfies ExportedHandler<Env>;

export class MatchRoom extends DurableObject<Env> {
  private saved?: Saved;
  private environment: Env;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.environment = env;
    ctx.blockConcurrencyWhile(async () => {
      this.saved = await ctx.storage.get<Saved>("match");
    });
  }
  private async persist(result: Result, command?: unknown) {
    const changed =
      command !== undefined && result.snapshot.revision !== this.saved?.snapshot.revision;
    const engines = [...(this.saved?.engines ?? [])];
    if (changed && !engines.includes(engineHash)) {
      // Preserve the exact executable rules, including across later deployments.
      if (!(await this.environment.REPLAYS.head(`engines/${engineHash}.json`)))
        await this.environment.REPLAYS.put(`engines/${engineHash}.json`, engineBundle);
      engines.push(engineHash);
    }
    const saved = {
      ...this.saved!,
      state: result.state,
      snapshot: result.snapshot,
      engines,
      eventCount: (this.saved?.eventCount ?? 0) + (changed ? 1 : 0),
      // Reconnects and rejected moves must not postpone finished-room cleanup.
      cleanupAt: result.snapshot.finished
        ? (this.saved?.cleanupAt ?? Date.now() + LOBBY_MS)
        : undefined,
    };
    // One atomic multi-key write commits the authoritative state and its journal entry.
    await this.ctx.storage.put({
      match: saved,
      ...(changed
        ? {
            [`event:${String(saved.eventCount).padStart(8, "0")}`]: { engine: engineHash, command },
          }
        : {}),
    });
    if (!this.saved?.snapshot.started && saved.snapshot.started) {
      metric("avoidant", "lobby.wait_ms", Date.now() - saved.created);
      metric("avoidant", "room.started");
    }
    if (!this.saved?.snapshot.finished && saved.snapshot.finished)
      metric("avoidant", "room.finished");
    this.saved = saved;
    const s = result.snapshot;
    const alarm = s.finished
      ? saved.cleanupAt!
      : s.started
        ? Math.min(s.deadline, s.turn === null || !s.turnDeadline ? s.deadline : s.turnDeadline)
        : this.saved.created + LOBBY_MS;
    await this.ctx.storage.setAlarm(alarm);
    if (s.finished) {
      try {
        await this.archive();
      } catch {
        /* The cleanup alarm retries before deleting state. */
      }
    }
  }
  private async archive() {
    const saved = this.saved;
    if (!saved || saved.archived || !saved.snapshot.finished) return;
    if (!saved.id) {
      saved.id = crypto.randomUUID();
      await this.ctx.storage.put("match", saved);
    }
    const snapshot = saved.snapshot;
    const record = saved.history ?? saved.id!;
    if (saved.initial && !saved.replayKey) {
      const storage = this.ctx.storage;
      const encoder = new TextEncoder();
      async function* lines() {
        yield JSON.stringify({ type: "initial", ...saved!.initial }) + "\n";
        let after: string | undefined;
        while (true) {
          const page = await storage.list({
            prefix: "event:",
            limit: 1000,
            ...(after ? { startAfter: after } : {}),
          });
          for (const [key, event] of page) {
            yield JSON.stringify({ type: "command", ...(event as object) }) + "\n";
            after = key;
          }
          if (page.size < 1000) break;
        }
        yield JSON.stringify({ type: "final", state: saved!.state }) + "\n";
      }
      const iterator = lines();
      const stream = new ReadableStream<BufferSource>({
        async pull(controller) {
          const line = await iterator.next();
          if (line.done) controller.close();
          else controller.enqueue(encoder.encode(line.value));
        },
      }).pipeThrough(new CompressionStream("gzip"));
      const compressed = await new Response(stream).arrayBuffer();
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", compressed)),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
      const key = `avoidant/${record}/${hash}.ndjson.gz`;
      await this.environment.REPLAYS.put(key, compressed, {
        httpMetadata: { contentType: "application/gzip" },
      });
      saved.replayKey = key;
      saved.replaySha256 = hash;
      await this.ctx.storage.put("match", saved);
    }
    await saveHistory(this.environment, {
      id: record,
      roomObject: this.ctx.id.toString(),
      map: saved.map,
      options: snapshot.options,
      startedAt: snapshot.startedAt,
      finishedAt: snapshot.finishedAt ?? saved.cleanupAt! - LOBBY_MS,
      players: snapshot.players,
      // Legacy live rooms cannot recover a lost starting board or move log.
      initial: saved.initial ?? { format: 1, unavailable: true },
      replayKey: saved.replayKey ?? null,
      replaySha256: saved.replaySha256 ?? null,
      engines: saved.engines ?? [],
    });
    saved.archived = true;
    await this.ctx.storage.put("match", saved);
  }
  /** Files the finished match, then returns the room to its lobby with whoever is connected. */
  private async again(actor: string): Promise<string | null> {
    const saved = this.saved!;
    if (!saved.snapshot.finished) return "Cannot play again";
    try {
      await this.archive();
    } catch {
      return "Match history is unavailable; try again";
    }
    const present = this.ctx
      .getWebSockets()
      .filter((ws) => ws.readyState === 1)
      .map((ws) => ws.deserializeAttachment() as Attachment)
      .filter((peer) => !peer.readOnly)
      .map((peer) => peer.actor);
    const seed = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const result = await rules(saved.state, {
      kind: "again",
      actor,
      seed,
      present,
      now: Date.now(),
    });
    if (result.error) return result.error;
    // The next match has its own journal and history record; the room keeps its address.
    while (true) {
      const events = await this.ctx.storage.list({ prefix: "event:", limit: 128 });
      if (!events.size) break;
      await this.ctx.storage.delete([...events.keys()]);
    }
    this.saved = {
      ...saved,
      history: crypto.randomUUID(),
      archived: false,
      replayKey: undefined,
      replaySha256: undefined,
      initial: {
        format: 1,
        state: result.state,
        map: catalog[saved.map].options,
        engine: engineHash,
      },
      engines: [engineHash],
      eventCount: 0,
      cleanupAt: undefined,
      created: Date.now(),
    };
    await this.persist(result);
    metric("avoidant", "room.again");
    this.broadcast();
    return null;
  }
  /** A removed player's pending tickets open nothing and their screens are told and closed.
   * Released clients ignore the message; any close but 1000 makes them reconnect, where the
   * refusal is final. */
  private async expel(actor: string) {
    const tickets = await this.ctx.storage.list<{ actor: string }>({ prefix: "ticket:" });
    const theirs = [...tickets].filter(([, ticket]) => ticket.actor === actor).map(([key]) => key);
    if (theirs.length) await this.ctx.storage.delete(theirs);
    for (const ws of this.ctx.getWebSockets())
      if ((ws.deserializeAttachment() as Attachment).actor === actor) {
        // Told before the close: a close can reach a screen late.
        ws.send(JSON.stringify({ type: "removed" }));
        ws.close(4003, "Removed");
      }
  }
  /** A report of `player` by `actor`, with both accounts and the name the room showed; the
   * reporter sends only an id it was shown. Undefined when there is nobody to report. A block
   * is of the same players, by the same rule. */
  private report(actor: string, player: string) {
    const saved = this.saved!;
    const reporter = actor.replace(/^host:/, "");
    const seat = saved.snapshot.players.findIndex((p) => p.id === player && !p.removed);
    const member = actor === saved.host || saved.snapshot.players.some((p) => p.id === actor);
    if (seat < 0 || !member || player === reporter) return undefined;
    return {
      id: crypto.randomUUID(),
      game: "avoidant",
      room: saved.id ?? this.ctx.id.toString(),
      seat: String(seat + 1),
      // A player who typed no name is shown by seat number.
      name: saved.snapshot.players[seat].name || `Player ${seat + 1}`,
      reported: player,
      reporter,
    };
  }
  /** The host takes `player` out for good. Returns the rules' refusal, if any, having changed
   * nothing. Call inside the room's lock. */
  private async remove(actor: string, player: string): Promise<string | null> {
    const command = { kind: "remove", actor, player, now: Date.now() };
    const result = await rules(this.saved!.state, command);
    await this.persist(result, command);
    if (result.error) return result.error;
    await this.expel(player);
    this.broadcast();
    return null;
  }
  private broadcast() {
    const payload = JSON.stringify({
      type: "snapshot",
      snapshot: this.saved!.snapshot,
      map: this.saved!.map,
      neighbors: catalog[this.saved!.map].neighbors,
    });
    for (const ws of this.ctx.getWebSockets()) {
      // A socket the room has closed takes no more snapshots.
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(payload);
      } catch {
        ws.close(1011, "Send failed");
      }
    }
  }
  /** Seats the account, or lets its screen back in, and issues a socket ticket. Runs inside
   * the room's lock, so it asks the Accounts service nothing: a new account is seated only when
   * the Worker says it was admitted with exactly the accounts here now (`admitted`). Otherwise
   * the answer is those accounts (428), for the Worker to ask about and come back. */
  private async admit(input: {
    actor: string;
    host: boolean;
    authExpires: number;
    name?: string;
    admitted?: string[];
  }): Promise<Response> {
    const { actor, host, authExpires, name, admitted } = input;
    const saved = this.saved!;
    if (host) {
      // The screen that created the room controls it and takes no seat.
      if (saved.host !== actor) return json({ error: "Not this game's host" }, 403);
    } else {
      const command = {
        kind: "join",
        actor,
        name,
        now: Date.now(),
      };
      const result = await rules(saved.state, command);
      const seated = saved.snapshot.players.filter((p) => !p.removed).map((p) => p.id);
      if (!result.error && !seated.includes(actor)) {
        // Newly seated: with the host's account and every account in the match.
        const others = [...(saved.host ? [saved.host.replace(/^host:/, "")] : []), ...seated];
        if (admitted?.join() !== others.join()) return json({ others }, 428);
      }
      await this.persist(result, command);
      metric("avoidant", "room.join", 1, result.error ? "unavailable" : "ok");
      if (result.error) return json({ error: result.error }, 409);
    }
    const ticket = crypto.randomUUID();
    const tickets = await this.ctx.storage.list<{ expires: number; readOnly?: boolean }>({
      prefix: "ticket:",
    });
    // Bounded transient tickets, including reconnects that never upgraded.
    for (const [key, value] of tickets)
      if ((value as { expires: number }).expires < Date.now()) await this.ctx.storage.delete(key);
    if ([...tickets.values()].filter((t) => !t.readOnly && t.expires > Date.now()).length >= 32)
      return json({ error: "Too many pending connections" }, 429);
    await this.ctx.storage.put(`ticket:${ticket}`, {
      actor,
      authExpires,
      expires: Date.now() + 30_000,
    });
    this.broadcast();
    return json({
      ticket,
      preview: {
        map: saved.map,
        mode: saved.snapshot.options.mode,
        bordering: saved.snapshot.options.bordering,
      },
    });
  }
  async fetch(request: Request): Promise<Response> {
    // Serialize fetch and WS mutations across every awaited storage operation.
    return this.ctx.blockConcurrencyWhile(async () => {
      const url = new URL(request.url);
      if (url.pathname === "/directory") return directory(this.ctx.storage, request);
      if (url.pathname === "/quota" || url.pathname === "/discovery-quota") {
        const now = Date.now();
        const quota = (await this.ctx.storage.get<{ start: number; count: number }>("quota")) ?? {
          start: now,
          count: 0,
        };
        if (now - quota.start > 3600_000) {
          quota.start = now;
          quota.count = 0;
        }
        if (++quota.count > (url.pathname === "/discovery-quota" ? 600 : 60))
          return json({ error: "Rate limit" }, 429);
        await this.ctx.storage.put("quota", quota);
        await this.ctx.storage.setAlarm(quota.start + 3600_000);
        return json({ ok: true });
      }
      if (url.pathname === "/tv-create") {
        const pair: TVPair = {
          claim: crypto.randomUUID(),
          viewer: crypto.randomUUID(),
          expires: Date.now() + 10 * 60_000,
        };
        await this.ctx.storage.put("tv-pair", pair);
        await this.ctx.storage.setAlarm(pair.expires);
        return json(pair, 201);
      }
      if (url.pathname.startsWith("/tv-")) {
        const pair = await this.ctx.storage.get<TVPair>("tv-pair");
        if (!pair || pair.expires < Date.now()) return json({ error: "TV pairing expired" }, 410);
        if (url.pathname === "/tv-poll") {
          if (request.headers.get("Authorization") !== `TV ${pair.viewer}`)
            return json({ error: "Invalid TV session" }, 401);
          return json({ expires: pair.expires, display: pair.display });
        }
        const input = (await request.json()) as { claim: string; display?: TVPair["display"] };
        if (input.claim !== pair.claim || pair.display)
          return json({ error: "Invalid or used pairing" }, 409);
        if (url.pathname === "/tv-attach" && input.display) {
          pair.display = input.display;
          pair.expires = Date.now() + 24 * 3600_000;
          await this.ctx.storage.put("tv-pair", pair);
          await this.ctx.storage.setAlarm(pair.expires);
        }
        return json({ ok: true });
      }
      if (url.pathname === "/create") {
        if (this.saved) return json({ error: "Already created" }, 409);
        const input = (await request.json()) as {
          public?: boolean;
          map: keyof typeof catalog;
          mode: "collaborative" | "territory";
          bordering: boolean;
          turnBased: boolean;
          floodLimit: number | null;
          matchMinutes?: number;
          turnSeconds?: number | null;
          actor: string;
          id: string;
          hostOnly?: boolean;
        };
        const seed = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
        const result = await rules("", {
          kind: "create",
          neighbors: catalog[input.map].neighbors,
          fraction: 0.15625,
          seed,
          actor: input.actor,
          hostOnly: input.hostOnly === true,
          options: {
            mode: input.mode,
            bordering: input.bordering,
            turnBased: input.turnBased,
            floodLimit: input.floodLimit,
            matchMinutes: input.matchMinutes ?? 20,
            turnSeconds: input.turnSeconds === undefined ? 30 : input.turnSeconds,
          },
        });
        this.saved = {
          public: input.public === true,
          spectator: crypto.randomUUID(),
          state: result.state,
          snapshot: result.snapshot,
          map: input.map,
          created: Date.now(),
          id: input.id,
          host: input.hostOnly === true ? input.actor : undefined,
          initial: {
            format: 1,
            state: result.state,
            map: catalog[input.map].options,
            engine: engineHash,
          },
          engines: [engineHash],
          eventCount: 0,
        };
        if (!(await this.environment.REPLAYS.head(`engines/${engineHash}.json`)))
          await this.environment.REPLAYS.put(`engines/${engineHash}.json`, engineBundle);
        await this.persist(result);
        return json({ capability: this.saved.spectator });
      }
      if (!this.saved) return json({ error: "Match not found" }, 404);
      if (url.pathname === "/speech") {
        const { actor, input } = (await request.json()) as {
          actor?: string;
          input: { text: string; locale: string };
        };
        const auth = request.headers.get("Authorization") ?? "";
        const capability = auth.startsWith("Spectator ") ? auth.slice(10) : "";
        const display =
          capability &&
          (capability === this.saved.spectator ||
            this.saved.displays?.some(
              (d) => d.capability === capability && d.expires > Date.now(),
            ));
        if (!display && (!actor || this.saved.host !== `host:${actor}`))
          return json({ error: "Host or display authorization required" }, 401);
        // The result is called after the match is filed; the room's return to its lobby ends it.
        if (
          !this.saved.snapshot.started ||
          !input ||
          !commentaryAllowed(
            input,
            this.saved.snapshot.players,
            this.saved.snapshot.cells.length,
            this.saved.snapshot.finished,
          )
        )
          return json({ error: "Invalid commentary" }, 400);
        return json({ ok: true });
      }
      if (url.pathname === "/discovery") {
        const s = this.saved;
        if (
          !s.public ||
          s.snapshot.started ||
          s.snapshot.finished ||
          s.snapshot.players.length >= 8 ||
          Date.now() >= s.created + 600000
        )
          return json({ error: "Unavailable" }, 410);
        return json({
          id: s.id,
          game: "avoidant",
          options: { ...s.snapshot.options, map: s.map },
          players: s.snapshot.players.length,
          capacity: 8,
          created: s.created,
          expires: s.created + 600000,
        });
      }
      if (url.pathname === "/display-share") {
        if (this.saved.snapshot.finished || this.saved.archived)
          return json({ error: "Game finished" }, 410);
        const displays = (this.saved.displays ?? []).filter((d) => d.expires > Date.now());
        if (displays.length >= 128) {
          const active = new Set(
            this.ctx
              .getWebSockets()
              .filter((ws) => ws.readyState === 1)
              .map((ws) => (ws.deserializeAttachment() as Attachment).actor),
          );
          const idle = displays.findIndex((d) => !active.has(`display:${d.capability}`));
          if (idle < 0) return json({ error: "Display limit reached" }, 429);
          displays.splice(idle, 1);
        }
        const capability = crypto.randomUUID();
        displays.push({ capability, expires: Date.now() + 24 * 3600_000 });
        this.saved.displays = displays;
        await this.ctx.storage.put("match", this.saved);
        return json({ id: this.saved.id, capability });
      }
      if (url.pathname === "/watch") {
        const auth = request.headers.get("Authorization") ?? "";
        const capability = auth.startsWith("Spectator ") ? auth.slice(10) : "";
        if (
          !capability ||
          (capability !== this.saved.spectator &&
            !this.saved.displays?.some(
              (d) => d.capability === capability && d.expires > Date.now(),
            ))
        )
          return json({ error: "Invalid display capability" }, 401);
        const otherDisplays = this.ctx.getWebSockets().filter((ws) => {
          const peer = ws.deserializeAttachment() as Attachment;
          return ws.readyState === 1 && peer.readOnly && peer.actor !== `display:${capability}`;
        });
        if (otherDisplays.length >= 4)
          return json({ error: "Four TVs are already watching this game" }, 429);
        const tickets = await this.ctx.storage.list<{ expires: number; readOnly?: boolean }>({
          prefix: "ticket:",
        });
        let pending = 0;
        for (const [key, value] of tickets) {
          if (value.expires < Date.now()) await this.ctx.storage.delete(key);
          else if (value.readOnly) pending++;
        }
        if (pending >= 16) return json({ error: "Too many pending connections" }, 429);
        const ticket = crypto.randomUUID();
        await this.ctx.storage.put(`ticket:${ticket}`, {
          actor: `display:${capability}`,
          readOnly: true,
          authExpires: Date.now() + 24 * 3600_000,
          expires: Date.now() + 30_000,
        });
        return json({ ticket });
      }
      if (url.pathname === "/connect") return this.admit(await request.json());
      if (
        url.pathname.endsWith("/socket") &&
        request.headers.get("Upgrade")?.toLowerCase() === "websocket"
      ) {
        const ticket = url.searchParams.get("ticket") ?? "";
        if (!uuid.test(ticket)) return json({ error: "Invalid ticket" }, 401);
        const entry = await this.ctx.storage.get<{
          actor: string;
          expires: number;
          authExpires: number;
          readOnly?: boolean;
        }>(`ticket:${ticket}`);
        await this.ctx.storage.delete(`ticket:${ticket}`);
        if (!entry || entry.expires < Date.now()) return json({ error: "Ticket expired" }, 401);
        const sockets = this.ctx.getWebSockets().filter((ws) => ws.readyState === 1);
        const others = sockets.filter((ws) => {
          const peer = ws.deserializeAttachment() as Attachment;
          return !entry.readOnly || !peer.readOnly || peer.actor !== entry.actor;
        });
        if (
          entry.readOnly &&
          others.filter((ws) => (ws.deserializeAttachment() as Attachment).readOnly).length >= 4
        )
          return json({ error: "Four TVs are already watching this game" }, 429);
        for (const ws of sockets) {
          if (!others.includes(ws)) ws.close(1000, "Reconnected");
        }
        if (others.length >= 16) return json({ error: "Room connection limit" }, 429);
        const pair = new WebSocketPair();
        this.ctx.acceptWebSocket(pair[1]);
        pair[1].serializeAttachment({
          actor: entry.actor,
          readOnly: entry.readOnly,
          expires: Math.min(entry.authExpires, Date.now() + 15 * 60_000),
          window: Date.now(),
          messages: 0,
        } satisfies Attachment);
        pair[1].send(
          JSON.stringify({
            type: "snapshot",
            snapshot: this.saved.snapshot,
            map: this.saved.map,
            neighbors: catalog[this.saved.map].neighbors,
          }),
        );
        return new Response(null, { status: 101, webSocket: pair[0] });
      }
      return json({ error: "Not found" }, 404);
    });
  }
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    // A report or a block is sent to the Accounts service once the room's lock is released.
    let report: Parameters<typeof recordReport>[1] | undefined;
    let block: typeof report;
    let actor = "";
    await this.ctx.blockConcurrencyWhile(async () => {
      const a = ws.deserializeAttachment() as Attachment;
      if (!this.saved || Date.now() > a.expires) {
        ws.close(4001, "Reconnect to authenticate");
        return;
      }
      if (a.readOnly) {
        ws.close(1008, "Display is read-only");
        return;
      }
      if (typeof message !== "string" || message.length > 512) {
        ws.close(1009, "Invalid payload");
        return;
      }
      if (Date.now() - a.window > 1000) {
        a.window = Date.now();
        a.messages = 0;
      }
      if (++a.messages > 10) {
        ws.close(1008, "Rate limit");
        return;
      }
      ws.serializeAttachment(a);
      try {
        const input = JSON.parse(message);
        if (input.kind === "again") {
          const error = await this.again(a.actor);
          if (error) ws.send(JSON.stringify({ type: "error", error }));
          return;
        }
        if (input.kind === "report" && typeof input.player === "string") {
          report = this.report(a.actor, input.player);
          if (!report) ws.send(JSON.stringify({ type: "error", error: "Cannot report player" }));
          return;
        }
        if (input.kind === "block" && typeof input.player === "string") {
          block = this.report(a.actor, input.player);
          actor = a.actor;
          if (!block) ws.send(JSON.stringify({ type: "error", error: "Cannot block player" }));
          return;
        }
        if (input.kind === "remove" && typeof input.player === "string") {
          const error = await this.remove(a.actor, input.player);
          if (error) ws.send(JSON.stringify({ type: "error", error }));
          return;
        }
        let command: unknown;
        if (input.kind === "start") command = { kind: "start", actor: a.actor, now: Date.now() };
        else if (
          input.kind === "move" &&
          Number.isSafeInteger(input.sequence) &&
          input.sequence > 0
        )
          command = {
            kind: "move",
            actor: a.actor,
            sequence: input.sequence,
            action: input.action,
            now: Date.now(),
          };
        else throw new Error("Invalid action");
        const result = await rules(this.saved.state, command);
        await this.persist(result, command);
        this.broadcast();
        if (result.error) ws.send(JSON.stringify({ type: "error", error: result.error }));
      } catch {
        ws.send(JSON.stringify({ type: "error", error: "Invalid action" }));
      }
    });
    const say = (message: unknown) => {
      // The screen may have gone while the Accounts service answered.
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    if (report)
      say(
        (await recordReport(this.environment.PLAYER_SAFETY, report))
          ? { type: "reported", player: report.reported }
          : { type: "error", error: "Report not recorded; try again" },
      );
    if (!block) return;
    const { game, name, reported: blocked, reporter: blocker } = block;
    if (!(await recordBlock(this.environment.PLAYER_SAFETY, { game, name, blocked, blocker }))) {
      say({ type: "error", error: "Block not recorded; try again" });
      return;
    }
    say({ type: "blocked", player: blocked });
    // The host's block also removes the player, now that it is held. Anyone else's changes
    // nothing here: the rules refuse their removal. The room may have changed meanwhile.
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.saved) await this.remove(actor, blocked);
    });
  }
  webSocketClose(ws: WebSocket, code: number, reason: string) {
    ws.close(code, reason);
  }
  async alarm() {
    if (await this.ctx.storage.get("directory")) {
      await directory(this.ctx.storage, new Request("https://internal/directory"));
      return;
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      if (!this.saved || this.saved.snapshot.finished || !this.saved.snapshot.started) {
        if (this.saved?.snapshot.finished) {
          try {
            await this.archive();
          } catch {
            for (const ws of this.ctx.getWebSockets())
              ws.close(1011, "Match complete; archive pending");
            await this.ctx.storage.setAlarm(Date.now() + 15 * 60_000);
            return;
          }
        }
        for (const ws of this.ctx.getWebSockets())
          ws.close(1000, this.saved?.snapshot.finished ? "Match complete" : "Match expired");
        const retiring = this.saved?.id ?? (await this.ctx.storage.get<string>("retiring"));
        if (retiring) await this.ctx.storage.put("retiring", retiring);
        this.saved = undefined;
        await this.ctx.storage.delete("match");
        try {
          if (retiring) await this.environment.INVITATIONS?.retire(retiring);
          await this.ctx.storage.deleteAll();
        } catch {
          // Keep the code reserved until cleanup notification succeeds.
          await this.ctx.storage.setAlarm(Date.now() + 60_000);
        }
        return;
      }
      const command = { kind: "tick", now: Date.now() };
      await this.persist(await rules(this.saved.state, command), command);
      this.broadcast();
    });
  }
}
