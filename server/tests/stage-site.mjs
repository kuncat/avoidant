// The static fixture build of the shared screen's stage, answered from disk: no server.
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("../../build/", import.meta.url));
if (!existsSync(join(site, "fixture/stage.html")))
  throw new Error("No fixture build: run VITE_STAGE_FIXTURE=1 npx vite build");
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
};
export function answer(url) {
  const path = normalize(decodeURIComponent(new URL(url).pathname));
  let file = join(site, path);
  if (!extname(path) && existsSync(file + ".html")) file += ".html";
  if (!existsSync(file) || statSync(file).isDirectory()) return undefined;
  return { type: types[extname(file)] ?? "application/octet-stream", body: readFileSync(file) };
}
export function address(origin, map, change = {}) {
  const query = new URLSearchParams({
    map,
    players: "4",
    every: "700",
    pixels: String(1920 * 1080),
    antialias: "0",
    renderer: "stage",
    opened: "0",
    subdivisions: "4",
    ...change,
  });
  return `${origin}/fixture/stage?${query}`;
}
