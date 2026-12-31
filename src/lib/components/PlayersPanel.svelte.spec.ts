import "../../app.css";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-svelte";
import { setLocale } from "$lib/paraglide/runtime";
import PlayersPanel from "./PlayersPanel.svelte";

const players = [
  { id: "rude", name: "A very long player name that cannot fit beside three buttons" },
  { id: "cy", name: "Cy" },
];
const panel = (props: Partial<Parameters<typeof render<typeof PlayersPanel>>[1]> = {}) =>
  render(PlayersPanel, {
    open: true,
    players,
    onremove: vi.fn(),
    onreport: vi.fn().mockResolvedValue(undefined),
    onblock: vi.fn().mockResolvedValue(undefined),
    ...props,
  });

it("blocks a player once, then says so without leaving a remote's focus order", async () => {
  const onblock = vi.fn().mockResolvedValue(undefined);
  panel({ onblock });
  const block = page.getByRole("button", { name: "Block" }).first();
  await expect.element(block).toHaveAttribute("aria-pressed", "false");
  await block.click();
  expect(onblock).toHaveBeenCalledWith("rude");
  const blocked = page.getByRole("button", { name: "Blocked" });
  await expect.element(blocked).toHaveAttribute("aria-pressed", "true");
  await expect.element(blocked).toBeEnabled();
  await expect.element(blocked).toHaveClass(/opacity-60/);
  await blocked.click();
  expect(onblock).toHaveBeenCalledTimes(1);
  // The other row is untouched, and nobody has Remove without hosting.
  await expect.element(page.getByRole("button", { name: "Block", exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "Remove" }).elements()).toHaveLength(0);
});

it("shows the server's words when a block fails", async () => {
  panel({ onblock: vi.fn().mockRejectedValue(new Error("Block not recorded; try again")) });
  await page.getByRole("button", { name: "Block" }).first().click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Block not recorded; try again");
  await expect
    .element(page.getByRole("button", { name: "Block" }).first())
    .toHaveAttribute("aria-pressed", "false");
});

/** Every row's buttons sit side by side inside the panel, uncut, beside or under a name that
 *  is cut short when it does not fit. Returns whether names share the buttons' line. */
function layout() {
  const dialog = document.querySelector("dialog")!;
  const box = dialog.querySelector(".modal-box")!;
  const inside = box.getBoundingClientRect();
  expect(inside.left).toBeGreaterThanOrEqual(0);
  expect(inside.right).toBeLessThanOrEqual(innerWidth);
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
  const padding = parseFloat(getComputedStyle(box).paddingRight);
  let beside = true;
  for (const row of dialog.querySelectorAll("li")) {
    const buttons = [...row.querySelectorAll("button")];
    expect(buttons).toHaveLength(3);
    const at = buttons.map((button) => button.getBoundingClientRect());
    // One line, in the order Report, Block, Remove.
    expect(new Set(at.map((rect) => rect.top)).size).toBe(1);
    expect(at.map((rect) => rect.left)).toEqual(at.map((rect) => rect.left).sort((a, b) => a - b));
    expect(at[0].left).toBeGreaterThanOrEqual(inside.left + padding);
    expect(at[2].right).toBeLessThanOrEqual(inside.right - padding);
    for (const button of buttons)
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
    const name = row.querySelector("span")!;
    const named = name.getBoundingClientRect();
    expect(named.width).toBeGreaterThanOrEqual(64);
    expect(named.left).toBeGreaterThanOrEqual(inside.left + padding);
    expect(getComputedStyle(name).textOverflow).toBe("ellipsis");
    expect(getComputedStyle(name).whiteSpace).toBe("nowrap");
    beside &&= named.bottom > at[0].top;
  }
  // The long name is cut short, not wrapped or pushed off the row.
  const long = dialog.querySelector("li span")!;
  expect(long.scrollWidth).toBeGreaterThan(long.clientWidth);
  return beside;
}

it.each(["en", "bn"] as const)(
  "fits Report, Block and Remove on a phone 360 px wide, and on one line with the name when wider (%s)",
  async (locale) => {
    setLocale(locale, { reload: false });
    try {
      await page.viewport(360, 640);
      panel({ host: true });
      // The longest words: a player both reported and blocked.
      for (const button of [...document.querySelectorAll<HTMLElement>("li button")].slice(0, 2)) {
        button.click();
        await expect.element(button).toHaveAttribute("aria-pressed", "true");
      }
      expect(layout()).toBe(false);
      await page.viewport(800, 600);
      expect(layout()).toBe(true);
    } finally {
      setLocale("en", { reload: false });
    }
  },
);
