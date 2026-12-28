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

  /** What the remote is on, as a person would name it. */
  const focused = (page) =>
    page.evaluate(() => {
      const on = document.activeElement;
      if (!on || on === document.body) return null;
      return on.getAttribute("aria-label") || on.textContent.trim() || on.id;
    });
  /** Every control the four arrows reach from where the remote is, by pressing them. */
  const reach = async (page) => {
    const mark = () =>
      page.evaluate(() => {
        const on = document.activeElement;
        if (!on || on === document.body) return null;
        on.dataset.reach ??= String((window.__reach = (window.__reach ?? 0) + 1));
        return on.dataset.reach;
      });
    const names = new Map();
    const queue = [];
    const visit = async () => {
      const id = await mark();
      if (!id || names.has(id)) return;
      names.set(id, await focused(page));
      queue.push(id);
    };
    await visit();
    while (queue.length) {
      const id = queue.shift();
      for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
        await page.evaluate((id) => document.querySelector(`[data-reach="${id}"]`).focus(), id);
        await page.keyboard.press(key);
        await visit();
      }
    }
    return [...names.values()];
  };
  /** Every control on screen that can be used, by the same names. */
  const controls = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll("button, input, select, a[href], [tabindex]")]
        .filter(
          (el) =>
            !el.disabled &&
            el.tabIndex >= 0 &&
            el.getClientRects().length > 0 &&
            getComputedStyle(el).visibility !== "hidden",
        )
        .map((el) => el.getAttribute("aria-label") || el.textContent.trim() || el.id),
    );
  const everyControlReachable = async (page, where) => {
    // A turn's countdown changes a control's words between two readings.
    const steady = (names) => names.map((name) => name.replace(/\d+s left/, "s left"));
    const reached = steady(await reach(page));
    for (const control of steady(await controls(page)))
      assert.ok(reached.includes(control), `${where}: the remote reaches "${control}": ${reached}`);
    return reached;
  };
  /** Presses arrows along the shortest way the remote has to a control. */
  const go = async (page, name) => {
    for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"])
      for (let i = 0; i < 12; i++) {
        if ((await focused(page)) === name) return;
        await page.keyboard.press(key);
      }
    assert.equal(await focused(page), name);
  };
  /** How a card and its main button look, with the remote off the button. */
  const look = async (page) => {
    await page.evaluate(() => {
      window.__on = document.activeElement;
      window.__on?.blur();
    });
    await page.waitForTimeout(500);
    return page.evaluate(() => {
      const main = [...document.querySelectorAll(".panel-card .btn-primary")].at(-1);
      const card = getComputedStyle(document.querySelector(".panel-card"));
      const button = getComputedStyle(main);
      window.__on?.focus();
      return {
        card: [card.backgroundColor, card.borderRadius, card.fontFamily, card.textAlign],
        button: [button.backgroundColor, button.color, button.borderRadius, button.fontWeight],
        page: getComputedStyle(document.querySelector(".avoidant-backdrop") ?? document.body)
          .backgroundImage,
      };
    });
  };
  /** A device voice that records what it is asked to say, for `language` only. */
  const voiced = (page, language) =>
    page.addInitScript((language) => {
      window.__said = [];
      window.KuncatSpeech = {
        available: () => true,
        voice: (locale) => (language && locale.startsWith(language) ? "test-voice" : ""),
        speak: (text) => window.__said.push(text),
        cancel() {},
      };
    }, language);
  const named = (page, name) =>
    page.addInitScript((name) => localStorage.setItem("avoidant:playerName", name), name);

  // No sign-in: the pairing code, and a game by its sharing code.
  const guest = await open(screen, "", []);
  await voiced(guest, "");
  await guest.goto(`${h.url}avoidant?tv=1`);
  await guest.getByRole("heading", { name: "Scan with your phone" }).waitFor();
  await guest.getByAltText("Scan with your phone to play Avoidant on this TV").waitFor();
  await guest.getByLabel("Watch a game", { exact: true }).waitFor();
  assert.equal(await guest.getByRole("button", { name: "Start", exact: true }).count(), 0);
  await everyControlReachable(guest, "pairing");
  await shot(guest, "avoidant-tv-signed-out");

  // Signed in without hosting: the same pairing screen.
  const free = await open(screen, "Free", []);
  await free.goto(`${h.url}avoidant?tv=1`);
  await free.getByRole("heading", { name: "Scan with your phone" }).waitFor();
  await free.context().close();

  // What the web shows: its New Game form and, below, its lobby.
  const phone = { width: 390, height: 844 };
  const a = await open(phone, "Host", ["games:host"]);
  const b = await open(phone, "Guest", []);
  await named(a, "anita82593");
  await named(b, "ben_1990");
  await a.goto(`${h.url}avoidant`);
  await a.getByRole("button", { name: "New Game", exact: true }).click();
  await a.getByRole("button", { name: "Start", exact: true }).waitFor();
  const webForm = await look(a);

  // Signed in and able to host: straight to a new game, with no pairing code requested.
  const tv = await open(screen, "Host", ["games:host"]);
  await voiced(tv, "en");
  const paired = [];
  const sent = [];
  tv.on("request", (r) => {
    if (new URL(r.url()).pathname === "/tv") paired.push(r.url());
    if (r.url().endsWith("/matches") && r.method() === "POST") sent.push(r.postDataJSON());
  });
  await tv.goto(`${h.url}avoidant?tv=1`);
  await tv.getByRole("heading", { name: "New Game" }).waitFor();
  await tv.getByLabel("Watch a game", { exact: true }).waitFor();
  assert.equal(await tv.getByRole("heading", { name: "Scan with your phone" }).count(), 0);
  // The form looks like the web's: the same card, button and page behind it.
  assert.deepEqual(await look(tv), webForm);
  // Every option the web's form gives a multiplayer host is here, and the remote reaches each.
  assert.ok(await focused(tv), "the remote starts on a control");
  const setup = await everyControlReachable(tv, "new game");
  for (const control of [
    "Collaborative",
    "Territory",
    "Flat",
    "Icosahedron",
    "Spheroid",
    "Geodesic icosphere",
    "Tetrahedron",
    "Cube",
    "Octahedron",
    "Dodecahedron",
    "Small",
    "Medium",
    "Large",
    "Decrease Match duration",
    "Increase Match duration",
    "Claims must border existing territory",
    "Turn-based",
    "Turn timer",
    "Decrease Turn duration",
    "Increase Turn duration",
    "Decrease Flood limit",
    "Increase Flood limit",
    "Public game",
    "Start",
    "watch-code",
    "Watch",
    "Exit",
  ])
    assert.ok(setup.includes(control), `${control} is reachable: ${setup}`);
  // Chosen with the remote alone: arrows to a control, OK to use it.
  for (const control of [
    "Cube",
    "Small",
    "Claims must border existing territory",
    "Increase Match duration",
    "Increase Turn duration",
    "Increase Flood limit",
    "Increase Flood limit",
  ]) {
    await tv
      .getByRole("button", { name: control, exact: true })
      .or(tv.getByRole("switch", { name: control, exact: true }))
      .focus();
    await tv.keyboard.press("Enter");
  }
  await shot(tv, "avoidant-tv-signed-in");
  let matchId;
  tv.on("response", async (r) => {
    if (r.url().endsWith("/matches") && r.status() === 201) matchId = (await r.json()).id;
  });
  await go(tv, "Start");
  await tv.keyboard.press("Enter");
  await tv.getByAltText("Join Avoidant on your phone").waitFor();
  const start = tv.getByRole("button", { name: "Start match", exact: true });
  await start.waitFor();
  assert.equal(await start.isDisabled(), true);
  assert.deepEqual(paired, []);
  assert.ok(matchId);
  const { matchMinutes, turnSeconds, floodLimit, ...chosen } = sent[0];
  assert.deepEqual(chosen, {
    hostOnly: true,
    public: false,
    mode: "territory",
    map: "cube-small",
    bordering: true,
    turnBased: true,
  });
  assert.ok(matchMinutes > 60, `a longer match than the usual 60 minutes: ${matchMinutes}`);
  assert.ok(turnSeconds > 5, `a longer turn than the usual 5 seconds: ${turnSeconds}`);
  assert.equal(floodLimit, 1, "two steps up from no limit: 0, then 1");
  await everyControlReachable(tv, "lobby, waiting");

  // The watching screen shows the hosted game from its code alone. Its device has no voice for
  // the game's language, and says so in place of the Voice control.
  await guest.getByLabel("Watch a game", { exact: true }).fill(matchId);
  await guest.getByRole("button", { name: "Watch", exact: true }).click();
  await guest.getByAltText("Join Avoidant on your phone").waitFor();
  assert.equal(await guest.getByRole("button", { name: "Start match", exact: true }).count(), 0);
  const silent = guest.getByRole("button", { name: "No English voice", exact: true });
  await silent.waitFor();
  assert.equal(await silent.isDisabled(), true);
  assert.equal(await guest.getByRole("button", { name: "Voice", exact: true }).count(), 0);
  assert.equal(await tv.getByRole("button", { name: "Voice", exact: true }).isEnabled(), true);

  // The account signed in on the TV also plays, from its phone.
  await a.goto(`${h.url}avoidant/?match=${matchId}`);
  await a.getByText("Waiting in lobby", { exact: false }).waitFor();
  await b.goto(`${h.url}avoidant/?match=${matchId}`);
  await b.getByText("Waiting in lobby", { exact: false }).waitFor();
  await tv.waitForFunction(() => document.activeElement?.textContent?.trim() === "Start match");
  for (const name of ["anita82593", "ben_1990"])
    await tv.locator(".panel-card").getByText(name, { exact: true }).waitFor();
  await everyControlReachable(tv, "lobby, ready");
  // The TV's lobby looks like the web's lobby.
  assert.deepEqual(await look(tv), await look(a));
  await go(tv, "Start match");
  await tv.waitForTimeout(800);
  await shot(tv, "avoidant-tv-lobby");
  const pass = (page) => page.getByRole("button", { name: "Pass", exact: true });
  const again = tv.getByRole("button", { name: "Play again", exact: true });
  for (const round of [1, 2]) {
    await go(tv, "Start match");
    await tv.keyboard.press("Enter");
    await tv.locator("canvas").waitFor();
    await pass(a).waitFor();
    // The control the remote was on is gone with the lobby: the remote is on another one, and
    // Exit is an arrow or two away. There is one way out on screen, not two.
    await tv.waitForFunction(() => document.activeElement?.closest("button"));
    assert.equal(await tv.getByRole("button", { name: "Exit", exact: true }).count(), 1);
    assert.equal(await tv.getByRole("button", { name: "Games", exact: true }).count(), 0);
    const playing = await everyControlReachable(tv, "playing");
    assert.ok(playing.includes("Exit"), `Exit is reachable in a game: ${playing}`);
    // With nothing focused at all, the first arrow puts the remote on a control.
    await tv.evaluate(() => document.activeElement.blur());
    await tv.keyboard.press("ArrowRight");
    assert.ok(await focused(tv), "an arrow brings the remote back to the controls");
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
    await everyControlReachable(tv, "finished");
    if (round === 2) break;
    await shot(tv, "avoidant-tv-finished");
    // The TV asks; the phones are back in the lobby of the same game.
    await go(tv, "Play again");
    await tv.keyboard.press("Enter");
    for (const page of [a, b]) await page.getByText("Waiting in lobby", { exact: false }).waitFor();
    await tv.waitForFunction(() => document.activeElement?.textContent?.trim() === "Start match");
    await tv.waitForTimeout(500);
    await shot(tv, "avoidant-tv-lobby-again");
  }
  // The commentary is read by the device's voice, with each player's short name: the caption
  // and the scores keep the whole name.
  const said = await tv.evaluate(() => window.__said);
  assert.ok(
    said.some((line) => /^(anita|ben) /.test(line)),
    `a player is named by a short name: ${said}`,
  );
  for (const line of said) assert.doesNotMatch(line, /82593|1990|_/);
  assert.deepEqual(await guest.evaluate(() => window.__said), [], "no voice, nothing spoken");
  await tv.getByLabel("Player scores").getByText("anita82593", { exact: false }).waitFor();
  // Voice off: the choice is kept, and the control shows it.
  await go(tv, "Voice");
  assert.equal(
    await tv.getByRole("button", { name: "Voice" }).getAttribute("aria-pressed"),
    "true",
  );
  await tv.keyboard.press("Enter");
  assert.equal(
    await tv.getByRole("button", { name: "Voice" }).getAttribute("aria-pressed"),
    "false",
  );
  // Reloading the TV returns to the game it hosts.
  await tv.reload();
  await again.waitFor();
  assert.equal(
    await tv.getByRole("button", { name: "Voice" }).getAttribute("aria-pressed"),
    "false",
  );
  // Leaving with the remote alone: arrows to Exit, OK, and the New Game form is back.
  await tv.waitForFunction(() => document.activeElement?.closest("button"));
  await go(tv, "Exit");
  await tv.keyboard.press("Enter");
  await tv.waitForURL((url) => url.pathname === "/" && url.searchParams.get("tv") === "1");
  assert.deepEqual(errors, []);
  console.log(
    "PASS: TV pairing, the web's look, every option and control by remote, voice, play again, exit",
  );
} finally {
  await browser?.close();
  await h?.close();
}
