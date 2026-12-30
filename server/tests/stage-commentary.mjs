// Build with VITE_STAGE_FIXTURE=1, then run from avoidant: node server/tests/stage-commentary.mjs.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { address, answer } from "./stage-site.mjs";

const origin = "https://stage.test";
const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route(`${origin}/**`, (route) => {
    const found = answer(route.request().url());
    return route.fulfill(
      found
        ? { status: 200, contentType: found.type, body: found.body }
        : { status: 404, body: "not found" },
    );
  });
  await page.goto(address(origin, "large"));
  await page.waitForFunction(() => window.stage);
  await page.evaluate(() => window.stage.holdSpeech());
  await page.waitForFunction(() => window.stage.read().speaking);
  const before = await page.evaluate(() => window.stage.read());
  const caption = await page.locator(".caption").innerText();
  // Exceed both caption reading time and stale-news interval while new plays arrive.
  await page.waitForTimeout(7000);
  const during = await page.evaluate(() => window.stage.read());
  assert.ok(during.open > before.open, "the match continued during speech");
  assert.equal(during.said.length, before.said.length, "no new line starts during playback");
  assert.equal(during.cancellations, 0, "no play cancels ongoing audio");
  assert.equal(await page.locator(".caption").innerText(), caption);
  await page.evaluate(() => window.stage.finishSpeech());
  await page.waitForFunction(
    (count) => window.stage.read().said.length > count,
    before.said.length,
  );
  const after = await page.evaluate(() => window.stage.read());
  assert.ok(after.said.every((text) => !/finds a|passes\.|Scores level/.test(text)));
  assert.deepEqual(errors, []);
  console.log(
    "PASS: live plays never interrupt speech; captions stay synchronized and commentary resumes",
    after.said,
  );
} finally {
  await browser.close();
}
