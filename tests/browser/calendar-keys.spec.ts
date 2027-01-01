import { expect, test, type Page } from "@playwright/test";
import { bar, guests, hold, main, open, saves, search } from "./helpers/in-hand";
import * as villas from "./helpers/stay-hand";

/* The keys of both calendars: N starts, arrows go from place to place, Enter takes, Esc puts down, Z undoes. */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

/** "10:00 with Ploy" or "Lagoon Pool Villa 13 to 14 Nov": what is in the hand, as the button says it. */
const inHand = async (page: Page) => (await main(page).innerText()).match(/\d\d:\d\d with \w+/)?.[0];
/** Presses an arrow and waits until something else is held. */
async function arrow(page: Page, key: "Up" | "Down" | "Left" | "Right") {
  const before = await inHand(page);
  await page.keyboard.press(`Arrow${key}`);
  await expect.poll(() => inHand(page)).not.toBe(before);
  await expect(main(page)).toBeFocused();
  return await inHand(page);
}

test("the day: up and down in time, left and right to another therapist, Enter takes it, Z undoes it", async ({ page }) => {
  await hold(page);
  await guests(page).getByRole("button", { name: /^Walk-in/ }).click();
  const down = await arrow(page, "Down");
  expect(down).toMatch(/^1[1-9]:\d\d with Ploy$/);
  expect(await arrow(page, "Up")).toBe("10:00 with Ploy");
  expect(await arrow(page, "Right")).toBe("10:00 with Mali");
  // Dao doesn't do this massage: there is nothing further right, and the key does nothing.
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(150);
  expect(await inHand(page)).toBe("10:00 with Mali");
  // Ploy is free then too; Nok isn't, so it is the time closest to it.
  expect(await arrow(page, "Left")).toBe("10:00 with Ploy");
  const nok = await arrow(page, "Left");
  expect(nok).toMatch(/^11:\d\d with Nok$/);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("toast")).toContainText(`Walk-in is booked, ${nok}`);
  expect(await saves(page)).toHaveLength(1);
  // The second of two fast presses books nothing more.
  await page.keyboard.press("z");
  await expect.poll(async () => (await saves(page, "undoTogether")).length).toBe(1);
  await page.keyboard.press("z");
  await page.waitForTimeout(150);
  expect(await saves(page, "undoTogether")).toHaveLength(1);
});

test("Esc puts it down from wherever the focus is, and what was typed comes back with Z", async ({ page }) => {
  await hold(page);
  await search(page).fill("Noa B");
  // The first one closes the list, as before.
  await page.keyboard.press("Escape");
  await expect(bar(page)).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("isn’t booked");
  await page.keyboard.press("z");
  await expect(bar(page)).toBeVisible();
  await expect(main(page)).toContainText("You typed “Noa B”");
});

test("while somebody types, with Ctrl, Cmd, Alt or Shift, and under an open window the keys do nothing", async ({ page }) => {
  await open(page, "ipad");
  const find = page.getByPlaceholder("Guest, service or staff");
  await find.fill("");
  await page.keyboard.type("n z");
  await expect(find).toHaveValue("n z");
  await expect(bar(page)).toHaveCount(0);
  await find.fill("");
  await find.blur();
  for (const held of ["Alt", "Shift"]) await page.keyboard.press(`${held}+n`);
  await expect(bar(page)).toHaveCount(0);
  await page.keyboard.press("n");
  await expect(main(page)).toContainText("10:00 with Ploy");
  // The list of guests is open and its field has the focus: arrows and Enter are its own.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  for (const held of ["Control", "Alt", "Shift", "Meta"]) await page.keyboard.press(`${held}+ArrowDown`);
  await bar(page).getByRole("button", { name: /^When/ }).click();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(150);
  await expect(main(page)).toContainText("10:00 with Ploy");
  expect(await saves(page)).toEqual([]);
});

test("with another alphabet on, the letters are where they are on the keyboard", async ({ page }) => {
  await open(page, "ipad");
  // N on a Thai keyboard.
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ื", code: "KeyN", bubbles: true })));
  await expect(main(page)).toContainText("10:00 with Ploy");
});

test("the week: right is the next day, down a later time or the next therapist", async ({ page }) => {
  await open(page, "ipad", "", "week");
  await page.keyboard.press("n");
  await expect(main(page)).toContainText("10:00 with Ploy");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowRight");
  await expect(main(page)).toContainText("Fri 13 Nov");
  await expect(main(page)).toBeFocused();
  await expect(main(page)).toContainText("with Ploy");
  const friday = (await inHand(page))!;
  await arrow(page, "Down");
  await expect(main(page)).toContainText("Fri 13 Nov");
  expect((await inHand(page))! > friday).toBe(true);
  expect(await arrow(page, "Up")).toBe(friday);
});

test("the list: along a row who else is free then, down to a later time", async ({ page }) => {
  await open(page, "ipad", "", "agenda");
  await page.keyboard.press("n");
  await expect(main(page)).toContainText("10:00 with Ploy");
  await page.keyboard.press("Escape");
  expect(await arrow(page, "Right")).toBe("10:00 with Mali");
  expect(await arrow(page, "Left")).toBe("10:00 with Ploy");
  expect((await arrow(page, "Down"))! > "10:00 with Ploy").toBe(true);
});

test("the villas: along the row other nights, down another villa, Enter books and Z takes it back", async ({ page }) => {
  await villas.openHotel(page, { width: 1280, height: 900 });
  await page.keyboard.press("n");
  await villas.newGuest(page, "Zoe Sample");
  await expect(villas.main(page)).toHaveText(/Book Lagoon Pool Villa.*13 to 14 Nov/);
  const says = () => villas.main(page).innerText();
  const press = async (key: string) => { const before = await says(); await page.keyboard.press(key); await expect.poll(says).not.toBe(before); return await says(); };
  expect(await press("ArrowRight")).toContain("Book Lagoon Pool Villa");
  expect(await press("ArrowLeft")).toMatch(/Book Lagoon Pool Villa[^]*13 to 14 Nov/);
  const other = await press("ArrowDown");
  expect(other).not.toContain("Lagoon");
  await expect(villas.main(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(villas.toast(page)).toContainText("Zoe Sample is booked");
  await page.keyboard.press("z");
  await expect(villas.toast(page)).toHaveCount(1);
  await expect.poll(async () => (await villas.calls(page, "undoStay")).length).toBe(1);
  // And Esc puts one down.
  await page.keyboard.press("n");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(villas.bar(page)).toHaveCount(0);
});

test("both ⋯ menus say the keys, the page doesn't", async ({ page }) => {
  const words = page.getByText("On a keyboard: N starts a new one");
  await open(page, "ipad");
  await expect(words).toHaveCount(0);
  await page.getByRole("button", { name: "More for the calendar" }).click();
  await expect(words).toBeVisible();
  await villas.openHotel(page);
  await expect(words).toHaveCount(0);
  await page.getByRole("button", { name: "More calendar tools" }).click();
  await expect(words).toBeVisible();
});
