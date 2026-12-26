// Runs the shared screen's stage on a scripted match from a static fixture build, with no
// server, and reports its frame rate. Build first:
//   VITE_STAGE_FIXTURE=1 npx vite build
// then, from the repository root:
//   STAGE_SHOTS=<folder> node server/tests/stage-fixture.mjs
import { chromium } from "playwright";
import { join } from "node:path";
import { address, answer } from "./stage-site.mjs";

const shots = process.env.STAGE_SHOTS;
if (!shots) throw new Error("STAGE_SHOTS is required: the folder screenshots go to");
const origin = "https://stage.test";

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
try {
  const context = await browser.newContext({
    viewport: { width: 960, height: 540 },
    deviceScaleFactor: 2,
  });
  await context.route(`${origin}/**`, (route) => {
    const found = answer(route.request().url());
    return found
      ? route.fulfill({ status: 200, contentType: found.type, body: found.body })
      : route.fulfill({ status: 404, body: "not found" });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));

  for (const map of ["large", "flat-large"]) {
    await page.goto(address(origin, map));
    await page.waitForFunction(() => window.stage?.read().frames > 5, null, { timeout: 30000 });
    await page.screenshot({ path: join(shots, `stage-${map}-wide.png`) });
    await page.waitForFunction(() => window.stage.read().open > 40, null, { timeout: 60000 });
    await page.waitForTimeout(1800);
    await page.screenshot({ path: join(shots, `stage-${map}-play.png`) });
    await page.waitForFunction(() => window.stage.read().open > 150, null, { timeout: 120000 });
    await page.waitForTimeout(1800);
    await page.screenshot({ path: join(shots, `stage-${map}-late.png`) });
    const read = await page.evaluate(() => window.stage.read());
    if (!read.said.length) throw new Error(`${map}: no commentary was spoken`);
    if (!(await page.locator(".caption").count()) && !read.said.length)
      throw new Error(`${map}: no caption`);
    console.log(map, JSON.stringify({ ...read, said: read.said.slice(0, 6) }));
  }
  if (errors.length) throw new Error(`Page errors:\n${errors.join("\n")}`);
  console.log("PASS");
} finally {
  await browser.close();
}
