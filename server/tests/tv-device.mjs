// Local-only harness; production has no authentication bypass.
// The Games TV app's Avoidant screens on a real TV, worked with the remote's own keys, from an
// unreleased build of the TV bundle: nothing is installed, deployed or written to production.
// The app's web view is sent to a fixture address on the games site and its requests are
// answered over its devtools socket: the bundle from disk, the Avoidant server by a local
// one, whose sockets are carried over the same devtools socket. The app's own sign-in decides
// the first screen: the New Game form for an account that may host (the form is exercised and
// never submitted, since the app would send that to production), else the pairing screen.
// The TV then watches a local game two headless phones play.
// TV_SIGN_IN=fixture is for a debug build that nobody has signed in to: the account service is
// answered here as a signed-in host, so the New Game form does start a game, on the local
// server, and the TV hosts it. Never set it for an app that holds a real sign-in.
// Build the bundle first (`npm run build:tv` in kuncat.com/tv), then from this repository:
//   TV_ADB_SERIAL=<serial> TV_APP=<package> TV_BUNDLE=<kuncat.com/tv/dist/android> \
//     TV_SHOTS=<folder> node server/tests/tv-device.mjs
import { startLocalMultiplayer } from "./local-harness.mjs";
import { localActorId } from "../../src/lib/multiplayer/local-identity.ts";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
const serial = required("TV_ADB_SERIAL");
const app = required("TV_APP");
const bundle = required("TV_BUNDLE");
const shots = required("TV_SHOTS");
const fixtureSignIn = process.env.TV_SIGN_IN === "fixture";
const accounts = "https://accounts.kuncat.com";
if (!existsSync(join(bundle, "index.html"))) throw new Error(`No TV bundle in ${bundle}`);
const port = 9334;
const site = "https://games.kuncat.com";
const fixture = `${site}/tv-fixture/`;
const api = "https://avoidant.multiplayer.games.kuncat.com";
const serverPort = 8793;
const local = `http://127.0.0.1:${serverPort}`;
const adb = (...args) =>
  execFileSync("adb", ["-s", serial, ...args], { maxBuffer: 64 * 1024 * 1024 });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const press = async (key) => {
  adb("shell", "input", "keyevent", key);
  await pause(350);
};
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};
const cors = [
  { name: "Access-Control-Allow-Origin", value: "*" },
  { name: "Access-Control-Allow-Headers", value: "Authorization, Content-Type" },
  { name: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
];

/** Runs in the page before its own code. The Avoidant server's sockets go out through the
 * devtools socket; the device's voice records what it is asked to say. An installed app
 * older than this bundle has no `voice` on its speech bridge: here it names a stand-in for
 * English, and the app's own engine still speaks. */
const inPage = `(() => {
  const Real = window.WebSocket;
  const open = new Map();
  let count = 0;
  window.__wsIn = (id, kind, data) => {
    const socket = open.get(id);
    if (!socket) return;
    if (kind === "open") {
      socket.readyState = 1;
      socket.onopen && socket.onopen({});
    } else if (kind === "message") socket.onmessage && socket.onmessage({ data });
    else {
      socket.readyState = 3;
      open.delete(id);
      socket.onclose && socket.onclose({ code: data });
    }
  };
  function Carried(url, protocols) {
    url = String(url);
    if (new URL(url).host !== ${JSON.stringify(new URL(api).host)}) return new Real(url, protocols);
    const id = ++count;
    const socket = {
      url,
      readyState: 0,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (data) => window.__wsOut(JSON.stringify({ id, kind: "send", data })),
      close() {
        socket.readyState = 3;
        open.delete(id);
        window.__wsOut(JSON.stringify({ id, kind: "close" }));
      },
    };
    open.set(id, socket);
    window.__wsOut(JSON.stringify({ id, kind: "open", url }));
    return socket;
  }
  Object.assign(Carried, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  window.WebSocket = Carried;
  if (${fixtureSignIn} && !localStorage.getItem("kuncat:games-tv")) {
    localStorage.setItem("kuncat:games-tv", "FIXTUREH." + "0".repeat(64));
    window.__fixtureSignIn = true;
  }
  window.__said = [];
  // The app's speech bridge is not there yet when a document starts: wrapped once it is.
  window.__recordSpeech = () => {
    const speech = window.KuncatSpeech;
    if (!speech) return false;
    const named = typeof speech.voice === "function";
    window.__voiceNamedByApp = named;
    window.KuncatSpeech = {
      available: () => speech.available(),
      voice: (locale) =>
        named ? speech.voice(locale) : /^en/.test(locale) ? "stand-in: installed app names none" : "",
      speak(text, locale) {
        window.__said.push(text);
        speech.speak(text, locale);
      },
      cancel: () => speech.cancel(),
    };
    return true;
  };
})()`;

// `pidof` fails when the app is not running.
const running = () => adb("shell", `pidof ${app} || true`).toString().trim();
let pid = running();
adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
if (!pid) {
  adb("shell", "monkey", "-p", app, "-c", "android.intent.category.LEANBACK_LAUNCHER", "1");
  await pause(6000);
  pid = running();
}
if (!pid) throw new Error(`${app} is not running on ${serial}`);
adb("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
let socket, home, harness, browser;
const report = {};
try {
  harness = await startLocalMultiplayer({ webPort: 5193, serverPort, games: true });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  const phone = async (actor, name) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    context.setDefaultTimeout(30000);
    await context.addInitScript(
      ({ actor, id, name }) => {
        localStorage.setItem("avoidant:playerName", name);
        window.__avoidantTestAccount = {
          login: async () => {},
          logout: async () => {},
          completeLogin: async () => {},
          token: async () => actor,
          account: async () => ({ id, username: actor, capabilities: ["games:host"] }),
        };
      },
      { actor, id: localActorId(actor), name },
    );
    return context.newPage();
  };

  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = pages.find((page) => page.type === "page");
  if (!target) throw new Error("The app shows no page");
  // Where to leave the app afterwards: where it was, unless an earlier run left it here.
  home = target.url.startsWith(fixture) ? `${site}/tv-bundle/index.html` : target.url;
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("No devtools socket"));
  });
  let sequence = 0;
  const waiting = new Map();
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? expression);
    return result.value;
  };
  const carried = new Map();
  let matchId;
  const toPage = (id, kind, data) =>
    void evaluate(`window.__wsIn(${id}, ${JSON.stringify(kind)}, ${JSON.stringify(data)})`).catch(
      () => {},
    );
  async function paused({ requestId, request }) {
    const url = new URL(request.url);
    const fulfill = (responseCode, type, body) =>
      send("Fetch.fulfillRequest", {
        requestId,
        responseCode,
        responseHeaders: [{ name: "Content-Type", value: type }, ...cors],
        body: Buffer.from(body).toString("base64"),
        // A request the page gave up on (it navigated away) can no longer be answered.
      }).catch(() => {});
    if (url.origin === accounts) {
      if (request.method === "OPTIONS") return fulfill(204, "text/plain", "");
      if (url.pathname !== "/v1/tv/session" || request.method !== "GET")
        return fulfill(404, "application/json", JSON.stringify({ error: "Not in the fixture" }));
      return fulfill(
        200,
        "application/json",
        JSON.stringify({ approved: true, capabilities: ["games:host"], name: "Fixture host" }),
      );
    }
    if (url.origin === api) {
      if (request.method === "OPTIONS") return fulfill(204, "text/plain", "");
      const headers = { origin: "null" };
      for (const [name, value] of Object.entries(request.headers))
        if (["authorization", "content-type"].includes(name.toLowerCase())) headers[name] = value;
      const response = await fetch(local + url.pathname + url.search, {
        method: request.method,
        headers,
        body: request.postData,
      });
      const body = Buffer.from(await response.arrayBuffer());
      if (url.pathname === "/matches" && response.status === 201)
        matchId = JSON.parse(body.toString()).id;
      return fulfill(
        response.status,
        response.headers.get("content-type") ?? "application/json",
        body,
      );
    }
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^\/tv-fixture\//, "");
    const file = join(bundle, path);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      console.error("unanswered", request.url);
      return fulfill(404, "text/plain", "not found");
    }
    return fulfill(200, types[extname(file)] ?? "application/octet-stream", readFileSync(file));
  }
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const asked = waiting.get(message.id);
      // The closing steps below wait for no answer.
      if (!asked) return;
      waiting.delete(message.id);
      if (message.error) asked.reject(new Error(message.error.message));
      else asked.resolve(message.result);
    } else if (message.method === "Fetch.requestPaused") void paused(message.params);
    else if (message.method === "Runtime.bindingCalled" && message.params.name === "__wsOut") {
      const { id, kind, url, data } = JSON.parse(message.params.payload);
      if (kind === "open") {
        const there = new URL(url);
        const out = new WebSocket(`ws://127.0.0.1:${serverPort}${there.pathname}${there.search}`, {
          headers: { origin: "null" },
        });
        carried.set(id, out);
        out.onopen = () => toPage(id, "open");
        out.onmessage = (event) => toPage(id, "message", String(event.data));
        out.onclose = (event) => toPage(id, "close", event.code);
      } else if (kind === "send") carried.get(id)?.send(data);
      else carried.get(id)?.close();
    }
  };
  const until = async (what, expression, seconds = 30) => {
    for (let i = 0; i < seconds * 2; i++) {
      if (await evaluate(expression).catch(() => false)) return;
      await pause(500);
    }
    const text = await evaluate("document.body.innerText").catch((error) => String(error));
    throw new Error(`${what}. The page says: ${text.slice(0, 600)}`);
  };
  const shot = async (name) => {
    await pause(1200);
    writeFileSync(join(shots, `device-${name}.png`), adb("exec-out", "screencap", "-p"));
  };
  const name = `(on => !on || on === document.body ? null :
    (on.getAttribute("aria-label") || on.textContent.trim() || on.id).replace(/\\d+s left/, "s left"))`;
  const focused = () => evaluate(`${name}(document.activeElement)`);
  const controls = () =>
    evaluate(`[...document.querySelectorAll("button, input, select, a[href], [tabindex]")]
      .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0)
      .map(${name})`);
  /** Every control the remote's four arrows reach from where it is, by pressing them. */
  const reach = async () => {
    const mark = () =>
      evaluate(`(() => { const on = document.activeElement;
        if (!on || on === document.body) return null;
        on.dataset.reach = on.dataset.reach || String((window.__reach = (window.__reach || 0) + 1));
        return on.dataset.reach; })()`);
    const names = new Map();
    const queue = [];
    const visit = async () => {
      const id = await mark();
      if (!id || names.has(id)) return;
      names.set(id, await focused());
      queue.push(id);
    };
    await visit();
    while (queue.length) {
      const id = queue.shift();
      for (const key of ["DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT"]) {
        await evaluate(`document.querySelector('[data-reach="${id}"]').focus()`);
        await press(`KEYCODE_${key}`);
        await visit();
      }
    }
    return [...names.values()];
  };
  const everyControlReachable = async (where) => {
    const reached = await reach();
    const missed = (await controls()).filter((control) => !reached.includes(control));
    assert.deepEqual(missed, [], `${where}: the remote reaches every control: ${reached}`);
    return reached;
  };
  const on = (label) =>
    evaluate(`[...document.querySelectorAll("button, input")].find(el =>
      (el.getAttribute("aria-label") || el.textContent.trim()) === ${JSON.stringify(label)}).focus()`);

  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Runtime.addBinding", { name: "__wsOut" });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: inPage });
  await send("Fetch.enable", {
    patterns: [
      { urlPattern: `${fixture}*` },
      { urlPattern: `${api}/*` },
      ...(fixtureSignIn ? [{ urlPattern: `${accounts}/*` }] : []),
    ],
  });
  await send("Page.navigate", { url: `${fixture}index.html` });
  await until(
    "The launcher did not open",
    `!!document.querySelector('button[aria-label="Avoidant"]')`,
  );
  report.view = await evaluate("`${innerWidth}x${innerHeight} at ${devicePixelRatio}`");
  assert.ok(await evaluate("window.__recordSpeech()"), "the app has a speech bridge");
  report.voiceNamedByApp = await evaluate("window.__voiceNamedByApp");
  report.voice = await evaluate(`window.KuncatSpeech && window.KuncatSpeech.voice("en")`);
  await on("Avoidant");
  await press("KEYCODE_DPAD_CENTER");
  await until("Avoidant did not open", `!!document.querySelector(".panel-card")`);
  await pause(1500);
  report.first = (await evaluate(`!!document.querySelector("form[aria-labelledby]")`))
    ? "New Game form"
    : "pairing screen";
  assert.ok(await focused(), "the remote starts on a control");
  await shot(report.first === "New Game form" ? "new-game" : "pairing");
  report.firstScreenControls = await everyControlReachable(report.first);
  if (report.first === "New Game form") {
    // OK on the remote uses a control: a card, a checkbox and a stepper.
    await on("Cube");
    await press("KEYCODE_DPAD_CENTER");
    await on("Claims must border existing territory");
    await press("KEYCODE_DPAD_CENTER");
    await on("Increase Match duration");
    await press("KEYCODE_DPAD_CENTER");
    // No turn timer: the sweep of a game's controls takes longer than a timed turn.
    await on("Turn timer");
    await press("KEYCODE_DPAD_CENTER");
    report.chosen = await evaluate(`({
      cube: document.querySelector('button[aria-label="Cube"]').getAttribute("aria-pressed"),
      bordering: document.querySelector('input[aria-label="Claims must border existing territory"]').checked,
      minutes: document.querySelector('[role=group][aria-label="Match duration"] output').textContent.trim(),
    })`);
    assert.deepEqual(
      [report.chosen.cube, report.chosen.bordering],
      ["true", true],
      "OK on the remote chooses a card and ticks a checkbox",
    );
    assert.notEqual(report.chosen.minutes, "1 hr", "OK on the remote steps the match duration");
    await shot("new-game-chosen");
  }

  const a = await phone("Host", "anita82593");
  const b = await phone("Guest", "anita82513");
  const hosting = fixtureSignIn && report.first === "New Game form";
  const lobby = `!!document.querySelector('img[alt="Join Avoidant on your phone"]')`;
  const listed = `document.querySelector(".panel-card").innerText.includes("anita82513")`;
  if (hosting) {
    // The TV hosts: Start on the form, the phones join, Start match on the lobby.
    await on("Start");
    await press("KEYCODE_DPAD_CENTER");
    await until("The lobby did not open", lobby);
    assert.ok(matchId, "the TV created a game on the local server");
    for (const page of [a, b]) {
      await page.goto(`${harness.url}avoidant/?match=${matchId}`);
      await page.getByText("Waiting in lobby", { exact: false }).waitFor();
    }
    await until("The lobby does not list both players", listed);
    await until(
      "Start match did not take the remote",
      `document.activeElement.textContent.trim() === "Start match"`,
      10,
    );
    await shot("lobby");
    report.lobbyControls = await everyControlReachable("lobby");
    await on("Start match");
    await press("KEYCODE_DPAD_CENTER");
  } else {
    // A local game for the TV to watch: its code is typed in by this script, not the remote.
    a.on("response", async (r) => {
      if (r.url().endsWith("/matches") && r.status() === 201) matchId = (await r.json()).id;
    });
    await a.goto(`${harness.url}avoidant`);
    await a.getByRole("button", { name: "New Game", exact: true }).click();
    await a.getByRole("button", { name: /^Territory/ }).click();
    await a.getByRole("button", { name: "Start", exact: true }).click();
    await a.getByRole("button", { name: "Start match", exact: true }).waitFor();
    assert.ok(matchId);
    await evaluate(
      `(() => { const field = document.getElementById("watch-code");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify("MATCH")});
      field.dispatchEvent(new Event("input", { bubbles: true })); })()`.replace("MATCH", matchId),
    );
    await on("Watch");
    await press("KEYCODE_DPAD_CENTER");
    await until("The lobby did not open", lobby);
    await b.goto(`${harness.url}avoidant/?match=${matchId}`);
    await b.getByText("Waiting in lobby", { exact: false }).waitFor();
    await until("The lobby does not list both players", listed);
    await shot("lobby");
    report.lobbyControls = await everyControlReachable("lobby");
    await a.getByRole("button", { name: "Start match", exact: true }).click();
  }
  await until(
    "The match did not start on the TV",
    `!!document.querySelector("canvas") && !document.querySelector(".panel-card")`,
  );
  await pause(3000);
  // The lobby's card has gone: the remote is on a control of the game.
  assert.ok(
    await evaluate(`!!document.activeElement.closest("button")`),
    "the remote is on a control when the match starts",
  );
  report.exits = await evaluate(
    `[...document.querySelectorAll("button")].filter(b => ["Exit", "Games"].includes(b.textContent.trim())).length`,
  );
  assert.equal(report.exits, 1, "one way out on screen");
  await shot("playing");
  report.playingControls = await everyControlReachable("playing");
  assert.ok(report.playingControls.includes("Exit"), "Exit is reachable in a game");
  // With nothing focused, an arrow puts the remote on a control.
  await evaluate("document.activeElement.blur()");
  await press("KEYCODE_DPAD_RIGHT");
  assert.ok(await focused(), "an arrow brings the remote back to the controls");

  // The players pass; the commentary is read with their short names.
  for (const page of [a, b]) {
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll("button")].find((x) => x.textContent === "Pass");
      return button && !button.disabled;
    });
    await page.getByRole("button", { name: "Pass", exact: true }).click();
    await pause(3500);
  }
  await pause(3000);
  report.said = await evaluate("window.__said");
  report.scores = await evaluate(
    `document.querySelector('[aria-label="Player scores"]').innerText`,
  );
  assert.ok(
    report.said.some((line) => /^anita (93|13) /.test(line)),
    `players are named by short names: ${report.said}`,
  );
  for (const line of report.said) assert.doesNotMatch(line, /825/);
  if (hosting)
    await until(
      "Play again did not take the remote",
      `document.activeElement.textContent.trim() === "Play again"`,
      20,
    );
  await shot("finished");
  report.finishedControls = await everyControlReachable("finished");

  // Back: the first press only says so; any other key takes that away.
  const notice = `document.body.innerText.includes("Press Back again to leave")`;
  await press("KEYCODE_BACK");
  await until("The first Back did not show its notice", notice, 5);
  await shot("back-once");
  await press("KEYCODE_DPAD_RIGHT");
  await until("Another key did not take the notice away", `!(${notice})`, 5);
  assert.ok(await evaluate(`!!document.querySelector("canvas")`), "still in the game");
  // Out with the arrows and OK alone.
  for (let i = 0; i < 8 && (await focused()) !== "Exit"; i++) await press("KEYCODE_DPAD_RIGHT");
  assert.equal(await focused(), "Exit");
  await press("KEYCODE_DPAD_CENTER");
  await until(
    "Exit did not return to the launcher",
    `!!document.querySelector('button[aria-label="Avoidant"]')`,
    10,
  );
  await shot("after-exit");
  console.log(JSON.stringify(report, null, 2));
  console.log("PASS: the TV's Avoidant screens on the device, by the remote's own keys");
} finally {
  if (socket?.readyState === 1 && home) {
    const id = 1e6;
    socket.send(
      JSON.stringify({
        id: id - 1,
        method: "Runtime.evaluate",
        params: {
          expression: `window.__fixtureSignIn && localStorage.removeItem("kuncat:games-tv")`,
        },
      }),
    );
    socket.send(JSON.stringify({ id, method: "Fetch.disable" }));
    socket.send(JSON.stringify({ id: id + 1, method: "Page.navigate", params: { url: home } }));
    await pause(1500);
  }
  socket?.close();
  await browser?.close();
  await harness?.close();
  adb("forward", "--remove", `tcp:${port}`);
}
