import { expect, test, type Page } from "@playwright/test";
import { bar, guests, held, hold, main, open, search } from "./helpers/in-hand";

/*
 * What is held on Staff bookings on every screen: a small phone, an iPad, a low window, and text twice as large. The
 * one filled button is always on the screen, and some of the calendar stays in sight above the bar.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

const SCREENS = [
  { name: "a phone, text twice as large", width: 390, height: 844, twice: true, touch: true },
  { name: "a small phone", width: 320, height: 640, twice: false, touch: true },
  { name: "a small phone, text twice as large", width: 320, height: 640, twice: true, touch: true },
  { name: "an iPad upright, text twice as large", width: 768, height: 1024, twice: true, touch: true },
  { name: "an iPad, text twice as large", width: 1180, height: 820, twice: true, touch: true },
  { name: "a low window", width: 1280, height: 560, twice: false, touch: false },
] as const;

/** The button can be seen and pressed, the page doesn't go sideways, and what is chosen from can be reached above the bar. */
async function fits(page: Page, reach: string, testid = "in-hand") {
  await expect(page.getByTestId(testid)).toBeVisible();
  await expect.poll(() => page.evaluate((testid) => {
    const bar = document.querySelector(`[data-testid=${testid}]`)!, main = document.querySelector(`[data-testid=${testid}-main]`)!, close = [...bar.querySelectorAll("button")].find((one) => /^Close|^Keep/.test(one.getAttribute("aria-label") ?? ""));
    const seen = (one: Element) => {
      const { left, right, top, bottom } = one.getBoundingClientRect(), hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && hit !== null && one.contains(hit);
    };
    return { main: seen(main), close: close ? seen(close) : null, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  }, testid)).toEqual({ main: true, close: true, sideways: 0 });
  await expect.poll(() => page.locator(reach).first().evaluate((one) => {
    one.scrollIntoView({ block: "start" });
    const { left, width, top, bottom } = one.getBoundingClientRect();
    let free = 0;
    for (let y = Math.max(0, top); y < Math.min(bottom, innerHeight); y += 2) if (one.contains(document.elementFromPoint(left + width / 2, y))) free += 2;
    return free;
  })).toBeGreaterThanOrEqual(40);
}

for (const { name, width, height, twice, touch } of SCREENS) test.describe(name, () => {
  test.use({ hasTouch: touch });

  test("New, the guest, the rest, a break: the button stays in reach", async ({ page }) => {
    await open(page, "phone", "&tabbar");
    await page.setViewportSize({ width, height });
    if (twice) await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    await page.getByRole("button", { name: "New appointment" }).first().click();
    // The list of guests is all on the screen, whatever is behind it.
    const list = (await guests(page).boundingBox())!;
    expect([list.x >= 0, list.y >= 0, list.x + list.width <= width, list.y + list.height <= height, list.height >= 150]).toEqual([true, true, true, true, true]);
    await page.keyboard.press("Escape");
    await fits(page, "[data-empty-place]");

    await bar(page).getByRole("button", { name: "How it’s paid, pressure and note" }).click();
    await page.getByRole("button", { name: "Add a break instead" }).click();
    await fits(page, "[data-empty-place]", "break-hand");
    await page.getByTestId("break-hand").getByRole("button", { name: /^Close/ }).click();

    await page.locator("[data-appointment-chip]").first().click();
    await fits(page, "[data-opened]", "open-booking");
    await page.getByTestId("open-booking").getByRole("button", { name: "Move", exact: true }).click();
    await fits(page, "[data-empty-place]", "move-hand");
  });
});


/** How much of what has the focus nothing covers: its left end and its middle line, from top to bottom. */
const focused = (page: Page) => page.evaluate(async () => {
  // The hours follow a sideways scroll one frame later.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const one = document.activeElement!, { left, right, top, bottom } = one.getBoundingClientRect(), over = [[(left + right) / 2, top + 4], [(left + right) / 2, bottom - 4], [left + 4, (top + bottom) / 2]].map(([x, y]) => document.elementFromPoint(x, y)).filter((hit) => !one.contains(hit));
  return { name: one.getAttribute("aria-label"), under: over.map((hit) => hit?.outerHTML.slice(0, 120) ?? "outside") };
});

test("with the keyboard no place gets the focus behind the bar or behind the hours", async ({ page }) => {
  await open(page, "ipad", "&team=9");
  await page.setViewportSize({ width: 900, height: 560 });
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bar(page).getByRole("button", { name: "Guest" })).toBeFocused();
  const names = new Set<string | null>();
  // Back from the bar through every place, the last therapist's last one first.
  for (let i = 0; i < 90; i++) {
    await page.keyboard.press("Shift+Tab");
    const at = await focused(page);
    if (!at.name?.match(/ to .* free$/)) continue;
    names.add(at.name);
    expect(at, at.name).toEqual({ name: at.name, under: [] });
  }
  expect(names.size).toBeGreaterThan(40);
  // Said once each: who, from when to when.
  for (const name of names) expect(name).toMatch(/^\w+, \d\d:\d\d to \d\d:\d\d, free$/);
});

test("on a phone the line without a connection takes its room from the calendar, not from the bar", async ({ page }) => {
  await hold(page, "phone", "&tabbar");
  await page.keyboard.press("Escape");
  const measure = async () => ({ bar: (await bar(page).boundingBox())!, days: (await page.getByTestId("hand-days").boundingBox())!, held: (await held(page).boundingBox())! });
  const before = await measure();
  // As the shell does: the page starts lower, and everything that fills the screen knows it.
  await page.evaluate(() => { document.documentElement.style.setProperty("--strip", "20px"); document.body.style.paddingTop = "20px"; });
  await expect.poll(async () => (await measure()).days.y).toBe(before.days.y + 20);
  const after = await measure();
  expect(after.bar).toEqual(before.bar);
  expect(after.held.y + after.held.height).toBeLessThanOrEqual(after.bar.y);
  await expect(main(page)).toBeInViewport({ ratio: 1 });
});

test("on a phone the calendar takes the screen at once: nothing glides under the next tap", async ({ page }) => {
  await page.addInitScript(() => {
    const seen = new Set<number>();
    const look = () => {
      const days = document.querySelector("[data-testid=hand-days]");
      if (days) seen.add(Math.round(days.getBoundingClientRect().y));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    Object.assign(window, { seenAt: () => [...seen] });
  });
  await hold(page, "phone", "&tabbar");
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { seenAt: () => number[] }).seenAt())).toHaveLength(1);
});
