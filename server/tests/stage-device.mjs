// Measures the shared screen's stage inside the TV app's web view on a device, from the
// static fixture build: the web view's requests for the games site are answered from disk
// over its devtools socket, so nothing is deployed or installed. Build first:
//   VITE_STAGE_FIXTURE=1 npx vite build
// then, with the TV app open on the device, from the repository root:
//   STAGE_ADB_SERIAL=<serial> STAGE_APP=<package> STAGE_SECONDS=<n> STAGE_SHOTS=<folder> \
//     STAGE_RUNS='stage:large:2073600:0:4:700:0,board:large:0:1:4:0:150' \\
//     node server/tests/stage-device.mjs
// A run is renderer:map:pixels:antialias:subdivisions:every:opened, the last two being the
// milliseconds between scripted moves and the cells open at the start. The phone's board
// ignores pixels and plays no moves.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { address, answer } from "./stage-site.mjs";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
const serial = required("STAGE_ADB_SERIAL");
const app = required("STAGE_APP");
const seconds = Number(required("STAGE_SECONDS"));
const shots = required("STAGE_SHOTS");
const runs = required("STAGE_RUNS")
  .split(",")
  .map((run) => {
    const [renderer, map, pixels, antialias, subdivisions, every, opened] = run.split(":");
    if (opened === undefined) throw new Error(`Incomplete run: ${run}`);
    return { renderer, map, pixels, antialias, subdivisions, every, opened };
  });
const port = 9333;
const origin = "https://games.kuncat.com";
const adb = (...args) =>
  execFileSync("adb", ["-s", serial, ...args], { maxBuffer: 64 * 1024 * 1024 });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const pid = adb("shell", "pidof", app).toString().trim();
if (!pid) throw new Error(`${app} is not running on ${serial}`);
adb("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
let socket;
let home;
try {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = pages.find((page) => page.type === "page");
  if (!target) throw new Error("The app shows no page");
  // Where to leave the app afterwards: where it was, unless an earlier run left it on the fixture.
  home = target.url.includes("/fixture/stage") ? `${origin}/` : target.url;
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
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const asked = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) asked.reject(new Error(message.error.message));
      else asked.resolve(message.result);
    } else if (message.method === "Fetch.requestPaused") {
      const found = answer(message.params.request.url);
      if (!found) console.error("unanswered", message.params.request.url);
      void send("Fetch.fulfillRequest", {
        requestId: message.params.requestId,
        responseCode: found ? 200 : 404,
        responseHeaders: [{ name: "Content-Type", value: found?.type ?? "text/plain" }],
        body: (found?.body ?? Buffer.from("not found")).toString("base64"),
        // A request the page gave up on (it navigated away) can no longer be answered.
      }).catch(() => {});
    }
  };
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? expression);
    return result.value;
  };
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Page.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: `${origin}/*` }] });

  for (const run of runs) {
    const name = `${run.renderer}-${run.map}-${run.pixels}-${run.antialias}-${run.subdivisions}`;
    await send("Page.navigate", { url: address(origin, run.map, run) });
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      await pause(500);
      ready = await evaluate("!!window.stage && window.stage.read().frames > 5").catch(() => false);
    }
    if (!ready) {
      const text = await evaluate("document.body.innerText").catch((error) => String(error));
      throw new Error(`${name}: no frames. Page says: ${text}`);
    }
    // Let shaders compile and the first shots settle before counting.
    await pause(4000);
    await evaluate("window.stage.reset()");
    await pause(seconds * 500);
    writeFileSync(join(shots, `device-${name}.png`), adb("exec-out", "screencap", "-p"));
    await pause(seconds * 500);
    const read = await evaluate("window.stage.read()");
    const size = await evaluate(
      "(() => { const c = document.querySelector('canvas'); return c.width + 'x' + c.height; })()",
    );
    console.log(
      name,
      JSON.stringify({
        backing: size,
        fps: +read.fps.toFixed(1),
        median: +read.median.toFixed(1),
        p95: +read.p95.toFixed(1),
        worst: +read.worst.toFixed(1),
        frames: read.frames,
        open: read.open,
        triangles: read.triangles,
      }),
    );
  }
  await send("Fetch.disable");
  await send("Page.navigate", { url: home });
} finally {
  socket?.close();
  adb("forward", "--remove", `tcp:${port}`);
}
