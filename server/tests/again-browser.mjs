// Local-only harness; production has no authentication bypass.
// Two phones finish a match, play again in the same room and finish that one too.
import { startLocalMultiplayer } from "./local-harness.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const shots = process.env.SCREENSHOT_DIR;
let browser, harness;
try {
  harness = await startLocalMultiplayer({ webPort: 5177, serverPort: 8796 });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  const created = await fetch("http://127.0.0.1:8796/matches", {
    method: "POST",
    headers: {
      Origin: new URL(harness.url).origin,
      Authorization: "Bearer a",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      map: "small",
      mode: "territory",
      bordering: false,
      turnBased: true,
      floodLimit: 0,
      turnSeconds: null,
    }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const errors = [];
  const phone = async (actor) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    context.setDefaultTimeout(20000);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${harness.url}?actor=${actor}&match=${id}`);
    return page;
  };
  const a = await phone("a");
  await a.getByRole("button", { name: "Start match", exact: true }).waitFor();
  const b = await phone("b");
  const start = a.getByRole("button", { name: "Start match", exact: true });
  const pass = (page) => page.getByRole("button", { name: "Pass", exact: true });
  const again = (page) => page.getByRole("button", { name: "Play again", exact: true });
  for (const round of [1, 2]) {
    await a.waitForFunction(
      () => !document.querySelector("button.btn-primary[disabled]"),
      undefined,
    );
    await start.click();
    await a.locator("canvas").waitFor();
    await pass(a).click();
    await b.waitForFunction(() => {
      const button = [...document.querySelectorAll("button")].find((x) => x.textContent === "Pass");
      return button && !button.disabled;
    });
    await pass(b).click();
    await again(a).waitFor();
    await again(b).waitFor();
    assert.equal(await start.count(), 0);
    await b.mouse.move(195, 600);
    if (shots) await b.screenshot({ path: `${shots}/avoidant-phone-finished-${round}.png` });
    if (round === 2) break;
    // The guest asks; both return to the lobby of the same room.
    await again(b).click();
    await start.waitFor();
    await b.getByText("Waiting in lobby", { exact: false }).waitFor();
    assert.equal(await again(a).count(), 0);
    assert.ok(a.url().includes(id));
    if (shots) await a.screenshot({ path: `${shots}/avoidant-phone-lobby-again.png` });
  }
  assert.deepEqual(errors, []);
  console.log("PASS: two phones play again in the same room");
} finally {
  await browser?.close();
  await harness?.close();
}
