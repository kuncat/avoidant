// Local-only harness; production has no authentication bypass.
// The Games site's Avoidant TV screen: without a sign-in it offers a pairing code; signed
// in it starts its own game, two phones join, and the TV starts it and plays again.
import { startLocalMultiplayer } from "./local-harness.mjs";
import { localActorId } from "../../src/lib/multiplayer/local-identity.ts";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const shots = process.env.SCREENSHOT_DIR;
let h, browser;
try {
  h = await startLocalMultiplayer({ webPort: 5178, serverPort: 8795, games: true });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  const errors = [];
  const open = async (viewport, actor, capabilities) => {
    const context = await browser.newContext({ viewport });
    context.setDefaultTimeout(20000);
    await context.addInitScript(
      ({ actor, id, capabilities }) => {
        window.__avoidantTestAccount = {
          login: async () => {},
          logout: async () => {},
          completeLogin: async () => {},
          token: async () => actor,
          account: async () => (actor ? { id, username: actor, capabilities } : null),
        };
      },
      { actor, id: actor ? localActorId(actor) : "", capabilities },
    );
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  };
  const screen = { width: 1280, height: 720 };
  // Entry animations finish before a picture is taken.
  const shot = async (page, name) => {
    if (!shots) return;
    await page.waitForTimeout(1000);
    await page.screenshot({ path: `${shots}/${name}.png` });
  };

  // No sign-in: the pairing code, and a game by its sharing code.
  const guest = await open(screen, "", []);
  await guest.goto(`${h.url}avoidant?tv=1`);
  await guest.getByRole("heading", { name: "Scan with your phone" }).waitFor();
  await guest.getByAltText("Scan with your phone to play Avoidant on this TV").waitFor();
  await guest.getByLabel("Watch a game", { exact: true }).waitFor();
  assert.equal(await guest.getByRole("button", { name: "Start game", exact: true }).count(), 0);
  await shot(guest, "avoidant-tv-signed-out");

  // Signed in without hosting: the same pairing screen.
  const free = await open(screen, "Free", []);
  await free.goto(`${h.url}avoidant?tv=1`);
  await free.getByRole("heading", { name: "Scan with your phone" }).waitFor();
  await free.context().close();

  // Signed in and able to host: straight to a new game, with no pairing code requested.
  const tv = await open(screen, "Host", ["games:host"]);
  const paired = [];
  tv.on("request", (r) => {
    if (new URL(r.url()).pathname === "/tv") paired.push(r.url());
  });
  await tv.goto(`${h.url}avoidant?tv=1`);
  await tv.getByRole("heading", { name: "New game" }).waitFor();
  await tv.getByLabel("Watch a game", { exact: true }).waitFor();
  assert.equal(await tv.getByRole("heading", { name: "Scan with your phone" }).count(), 0);
  // Every control is reachable with the remote's arrows, the code field included.
  const focused = () =>
    tv.evaluate(() => document.activeElement?.textContent?.trim() || document.activeElement?.id);
  const seen = [await focused()];
  for (let i = 0; i < 8; i++) {
    await tv.keyboard.press("ArrowDown");
    seen.push(await focused());
  }
  for (const control of [
    "Territory",
    "Collaborative",
    "Small",
    "Medium",
    "Large",
    "Start game",
    "watch-code",
    "Watch",
    "Games",
  ])
    assert.ok(seen.includes(control), `${control} is reachable: ${seen}`);
  await tv.getByRole("button", { name: "Small", exact: true }).click();
  await shot(tv, "avoidant-tv-signed-in");
  let matchId;
  tv.on("response", async (r) => {
    if (r.url().endsWith("/matches") && r.status() === 201) matchId = (await r.json()).id;
  });
  await tv.getByRole("button", { name: "Start game", exact: true }).click();
  await tv.getByAltText("Join Avoidant on your phone").waitFor();
  const start = tv.getByRole("button", { name: "Start game", exact: true });
  await start.waitFor();
  assert.equal(await start.isDisabled(), true);
  assert.deepEqual(paired, []);
  assert.ok(matchId);

  // The watching screen shows the hosted game from its code alone.
  await guest.getByLabel("Watch a game", { exact: true }).fill(matchId);
  await guest.getByRole("button", { name: "Watch", exact: true }).click();
  await guest.getByAltText("Join Avoidant on your phone").waitFor();
  assert.equal(await guest.getByRole("button", { name: "Start game", exact: true }).count(), 0);

  // The account signed in on the TV also plays, from its phone.
  const phone = { width: 390, height: 844 };
  const a = await open(phone, "Host", ["games:host"]);
  const b = await open(phone, "Guest", []);
  await a.goto(`${h.url}avoidant/?match=${matchId}`);
  await a.getByText("Waiting in lobby", { exact: false }).waitFor();
  await b.goto(`${h.url}avoidant/?match=${matchId}`);
  await b.getByText("Waiting in lobby", { exact: false }).waitFor();
  await tv.waitForFunction(() => document.activeElement?.textContent?.trim() === "Start game");
  await tv.waitForTimeout(800);
  await shot(tv, "avoidant-tv-lobby");
  const pass = (page) => page.getByRole("button", { name: "Pass", exact: true });
  const again = tv.getByRole("button", { name: "Play again", exact: true });
  for (const round of [1, 2]) {
    await tv.keyboard.press("Enter");
    await tv.locator("canvas").waitFor();
    await pass(a).waitFor();
    await tv.waitForTimeout(1500);
    if (round === 1) await shot(tv, "avoidant-tv-playing");
    for (const page of [a, b]) {
      await page.waitForFunction(() => {
        const button = [...document.querySelectorAll("button")].find(
          (x) => x.textContent === "Pass",
        );
        return button && !button.disabled;
      });
      await pass(page).click();
    }
    await again.waitFor();
    await tv.waitForFunction(() => document.activeElement?.textContent?.trim() === "Play again");
    if (round === 2) break;
    await shot(tv, "avoidant-tv-finished");
    // The TV asks; the phones are back in the lobby of the same game.
    await tv.keyboard.press("Enter");
    for (const page of [a, b]) await page.getByText("Waiting in lobby", { exact: false }).waitFor();
    await tv.waitForFunction(() => document.activeElement?.textContent?.trim() === "Start game");
    await tv.waitForTimeout(500);
    await shot(tv, "avoidant-tv-lobby-again");
  }
  // Reloading the TV returns to the game it hosts.
  await tv.reload();
  await again.waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: TV start with and without a sign-in, hosting from the TV, play again");
} finally {
  await browser?.close();
  await h?.close();
}
