import { expect, test, type Page } from "@playwright/test";
import { DESK_NOW } from "./helpers/desk-taps";

/* Today on a full day, an empty one, for the spa desk, without money and with reads that fail (today-fixture.tsx). */
test.use({ timezoneId: "Asia/Bangkok" });
const SIZES = { phone: { width: 390, height: 844 }, computer: { width: 1440, height: 900 } };
const shots = process.env.TODAY_SHOTS;
const open = async (page: Page, query = "") => {
  await page.clock.setFixedTime(DESK_NOW);
  await page.goto(`/tests/browser/today.html${query}`);
  await expect(page.locator("[data-fixture-ready] a").first()).toBeVisible();
};
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" });
  await page.screenshot({ path: `${shots}/${name}-whole.png`, fullPage: true, animations: "disabled" });
};
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const small = (page: Page) => page.locator("main button:visible, main a:visible").evaluateAll((all) =>
  all.filter((one) => one.getBoundingClientRect().height < 43.5).map((one) => `${one.textContent} ${Math.round(one.getBoundingClientRect().height)}`));
/** Buttons drawn as the one filled action. */
const filled = (page: Page) => page.locator("main button:visible").evaluateAll((all) =>
  all.filter((one) => one.className.split(" ").includes("bg-primary")).map((one) => one.textContent));

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  test.use({ viewport, hasTouch: size === "phone" });

  test("a full day: what waits, the money, the counts in one row and every list", async ({ page }) => {
    await open(page);
    const waiting = page.getByRole("region", { name: "Waiting for you" });
    await expect(waiting.getByRole("link", { name: /Message did not arrive: Farid Holm/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^In today ฿48,250 · refunds ฿2,500$/ })).toBeVisible();
    await fits(page);
    if (size === "phone") {
      expect(await small(page)).toEqual([]);
      // Four counts, one row, a finger high.
      const boxes = await page.getByRole("region", { name: "Hotel" }).getByRole("link").evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ top, height }) => [Math.round(top), Math.round(height)]));
      expect(boxes).toHaveLength(4);
      expect(new Set(boxes.map(([top]) => top)).size).toBe(1);
      for (const [, height] of boxes) expect(height).toBeGreaterThanOrEqual(44);
    } else {
      // The lists stand side by side.
      const tops = await Promise.all(["Arrivals", "Leaving", "Owing", "Spa"].map(async (name) => Math.round((await page.getByRole("region", { name, exact: true }).boundingBox())!.y)));
      expect(new Set(tops).size).toBe(1);
    }
    await expect(page.getByRole("link", { name: /^Balance due: 8 stays/ })).toBeVisible();
    const arrivals = page.getByRole("region", { name: "Arrivals" });
    await expect(arrivals.getByRole("listitem")).toHaveCount(8);
    await shot(page, `full-${size}`);
    await arrivals.getByRole("button", { name: "Show all 12: Arrivals" }).click();
    await expect(arrivals.getByRole("listitem")).toHaveCount(12);
    await expect(page.getByRole("region", { name: "Leaving" }).getByRole("heading")).toHaveText("Leaving 9");
    await expect(page.getByRole("region", { name: "Owing" }).getByRole("heading")).toHaveText("Owing 8");
  });

  test("the day's receipts open on a tap", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: /^In today/ }).click();
    const receipts = page.getByRole("list", { name: "Receipts" });
    await expect(receipts.getByRole("link")).toHaveCount(3);
    await fits(page);
    await shot(page, `money-${size}`);
  });

  test("visits not closed: paid ones picked, one Confirm, and the line goes when all are done", async ({ page }) => {
    await open(page);
    const line = page.getByRole("button", { name: "4 visits not closed" });
    await line.click();
    const confirm = page.getByRole("button", { name: "Confirm 2 visits" });
    await expect(confirm).toBeVisible();
    expect(await filled(page)).toEqual(["Confirm 2 visits"]);
    if (size === "phone") expect(await small(page)).toEqual([]);
    await fits(page);
    await shot(page, `close-${size}`);
    await page.getByRole("group", { name: "Bruno Vale" }).getByRole("button", { name: "No-show" }).click();
    await page.getByRole("group", { name: "Dario Fenn" }).getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Confirm 4 visits" }).click();
    await expect(page.getByRole("button", { name: /visits? not closed/ })).toHaveCount(0);
    // The button went with its line: the keyboard stays with the list.
    await expect(page.getByRole("heading", { name: "Waiting for you" })).toBeFocused();
  });

  test("nothing moves from under a finger when the waiting list comes in", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "4 visits not closed" })).toBeVisible();
    // The next time on this device, over a slow line: where the counts and the lists stand in every frame.
    await page.addInitScript(() => {
      const seen: Record<string, number[]> = { Hotel: [], Arrivals: [] };
      Object.assign(window, { seen });
      const look = () => {
        for (const [name, tops] of Object.entries(seen)) {
          const top = document.querySelector(`section[aria-label="${name}"]`)?.getBoundingClientRect().top;
          if (top !== undefined && Math.abs(top - (tops.at(-1) ?? -99)) > 1) tops.push(Math.round(top));
        }
        requestAnimationFrame(look);
      };
      look();
    });
    await page.goto("/tests/browser/today.html?late=400");
    await expect(page.getByRole("button", { name: "4 visits not closed" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Arrivals" }).getByRole("listitem")).toHaveCount(8);
    const seen = await page.evaluate(() => (window as unknown as { seen: Record<string, number[]> }).seen);
    expect(seen.Hotel).toHaveLength(1);
    expect(seen.Arrivals).toHaveLength(1);
  });

  test("the guest's visit page on: its link stands beside each name", async ({ page }) => {
    await open(page, "?visit=1");
    await expect(page.getByRole("region", { name: "Arrivals" }).getByRole("link", { name: /Open visit/ }).first()).toBeVisible();
    await fits(page);
    await shot(page, `visit-${size}`);
  });

  test("an empty day says so and keeps the counts", async ({ page }) => {
    await open(page, "?day=empty");
    await expect(page.getByText("Nothing is waiting.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Arriving 0" })).toBeVisible();
    // The first stay of the day starts here; nobody's list is shown for the rest.
    await expect(page.getByRole("region", { name: "Arrivals" })).toHaveText("Arrivals 0New stay");
    await expect(page.getByRole("region", { name: "Leaving" })).toHaveCount(0);
    await fits(page);
    await shot(page, `empty-${size}`);
  });

  test("the spa desk sees the spa only", async ({ page }) => {
    await open(page, "?who=spa");
    await expect(page.getByRole("link", { name: "Spa · 6 open" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Hotel" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Money taken" })).toHaveCount(0);
    await expect(page.locator('a[href^="/admin/hotel"], a[href^="/admin/chats"], a[href^="/admin/transfers"]')).toHaveCount(0);
    await shot(page, `spa-${size}`);
  });

  test("a new stay and a new massage start beside their lists, only for who may book", async ({ page }) => {
    await open(page);
    const stay = page.getByRole("region", { name: "Arrivals" }).getByRole("link", { name: "New stay" }), massage = page.getByRole("region", { name: "Spa", exact: true }).getByRole("link", { name: "New massage" });
    await expect(stay).toHaveAttribute("href", "/admin/hotel?new=1");
    await expect(massage).toHaveAttribute("href", "/admin/staff/calendar?new=1");
    // Each can be pressed: the row under it doesn't lie over it.
    await stay.click({ trial: true });
    await massage.click({ trial: true });
    // Twice the text: each stays whole beside its list's name, or under it.
    await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await shot(page, `new-large-${size}`);
    await open(page, "?mayNotBook");
    await expect(page.getByRole("region", { name: "Arrivals" }).getByRole("listitem")).toHaveCount(8);
    await expect(page.getByRole("region", { name: "Spa", exact: true }).getByRole("listitem")).toHaveCount(6);
    await expect(page.getByRole("link", { name: /^New / })).toHaveCount(0);
    await expect(page.locator("a[data-place]")).toHaveCount(0);
  });

  test("no money without the right to it", async ({ page }) => {
    await open(page, "?who=manager");
    await expect(page.getByRole("region", { name: "Waiting for you" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Money taken" })).toHaveCount(0);
    await shot(page, `manager-${size}`);
  });

  test("a failed read is said, with a way to ask again, and the rest stays", async ({ page }) => {
    await open(page, "?fail=1");
    await expect(page.getByRole("button", { name: "Try again: messages" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again: Spa" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Arrivals" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Check the bank/ })).toBeVisible();
    await fits(page);
    await shot(page, `failed-${size}`);
  });
});

const board = (page: Page) => page.getByRole("button", { name: "Board" });
const villas = (page: Page) => page.getByRole("list", { name: "Villas today" }), therapists = (page: Page) => page.getByRole("list", { name: "Therapists today" });

test("phone: the day board is one row of numbers until it is opened, and stays as it was left", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: SIZES.phone, hasTouch: true, timezoneId: "Asia/Bangkok" })).newPage();
  await open(page);
  const hotel = page.getByRole("region", { name: "Hotel" });
  await expect(board(page)).toHaveAttribute("aria-expanded", "false");
  // No taller than the counts it took the place of.
  await expect.poll(async () => Math.round((await hotel.boundingBox())!.height)).toBe(44);
  await expect(villas(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Therapists" })).toHaveCount(0);
  await board(page).click();
  await expect(villas(page).getByRole("listitem")).toHaveCount(3);
  await expect(therapists(page).getByRole("listitem")).toHaveCount(3);
  expect(await small(page)).toEqual([]);
  await fits(page);
  await shot(page, "board-phone");
  await page.reload();
  await expect(villas(page)).toBeVisible();
  // Twice the text: names and amounts wrap, and nothing goes past its bar or the screen.
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await expect.poll(() => villas(page).getByRole("link").evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent))).toEqual([]);
  await board(page).click();
  await expect(villas(page)).toHaveCount(0);
  await page.context().close();
});

test("phone: the spa desk's board is one line until it is opened", async ({ page }) => {
  await page.setViewportSize(SIZES.phone);
  await open(page, "?who=spa");
  await page.getByRole("button", { name: "6 massages today" }).click();
  await expect(therapists(page).getByRole("link")).toHaveCount(6);
  await expect(villas(page)).toHaveCount(0);
  await fits(page);
});

test("computer: every bar lies in its villa or at its time, adds up to the numbers, and opens the stay or the massage", async ({ page }) => {
  await page.setViewportSize(SIZES.computer);
  await open(page, "?villas=15");
  await page.clock.setFixedTime(new Date("2026-11-12T14:20:00+07:00"));
  await page.reload();
  const bars = villas(page).getByRole("link");
  await expect(bars).toHaveCount(23);
  await expect(page.locator("[data-phase=arriving]")).toHaveCount(12);
  await expect(page.locator("[data-phase=leaving]")).toHaveCount(9);
  const due = (await bars.allTextContents()).map((text) => Number(/฿([\d,]+) due/.exec(text)?.[1].replaceAll(",", "") ?? 0)).reduce((sum, one) => sum + one, 0);
  await expect(page.getByRole("link", { name: "Balance due: 8 stays, ฿61,400" })).toContainText("฿61,400");
  expect(due).toBe(61_400);
  await expect(page.getByRole("link", { name: "Ada Quist, arriving, Sea Fern Villa, ฿12,500 due" })).toHaveAttribute("href", "/admin/hotel?booking=fxbkg000000");
  // Leaving is the left half of the villa's line, arriving the right half.
  const [out, line, into] = await Promise.all(["[data-phase=leaving]", "[data-villa=villa0]", "[data-phase=arriving]"].map(async (one) => (await page.locator(one).first().boundingBox())!));
  expect(out.x + out.width).toBeLessThan(line.x + line.width / 2);
  expect(into.x).toBeGreaterThan(line.x + line.width / 2);
  // Nobody's villas wait behind their number.
  await expect(villas(page).getByRole("listitem")).toHaveCount(12);
  await page.getByRole("button", { name: "3 quiet" }).click();
  await expect(villas(page).getByRole("listitem")).toHaveCount(15);

  const massage = page.getByRole("link", { name: /^14:00 to 15:00: Farid Holm, Thai massage, with Mali, Booked$/ });
  await expect(massage).toHaveAttribute("href", /\/admin\/staff\/calendar\?date=2026-11-12&appointment=fxapt2$/);
  await expect(page.getByRole("link", { name: /^11:00 to 12:00: Dario Fenn.*Arrived$/ })).toContainText("11:00 Arrived");
  // The time now is said in words, and its line stands a third into the hour that began at 14:00.
  await expect(page.getByRole("region", { name: "Therapists" })).toContainText("Now 14:20");
  const hour = (await page.locator('[data-place][data-time="14:00"]').first().boundingBox())!, clock = (await page.locator("[data-now]").first().boundingBox())!, bar = (await massage.boundingBox())!;
  expect(Math.abs(clock.x - (hour.x + hour.width / 3))).toBeLessThan(2);
  expect(Math.abs(bar.x - hour.x)).toBeLessThan(2);
  await fits(page);
  for (const dark of [false, true]) {
    await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
    await shot(page, `board-computer-${dark ? "dark" : "light"}`);
    // Words on a bar 4.5 to 1, the bar's edge beside the page 3 to 1.
    const low = await page.evaluate(() => {
      const draw = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
      const paint = (...colors: string[]) => { draw.clearRect(0, 0, 1, 1); for (const color of colors) { draw.fillStyle = color; draw.fillRect(0, 0, 1, 1); } return [...draw.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const light = (rgb: number[]) => rgb.map((one) => one / 255).map((one) => one <= 0.04045 ? one / 12.92 : ((one + 0.055) / 1.055) ** 2.4).reduce((sum, one, index) => sum + one * [0.2126, 0.7152, 0.0722][index], 0);
      const ratio = (a: number[], b: number[]) => { const [high, low] = [light(a), light(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };
      const ground = getComputedStyle(document.querySelector("main")!).backgroundColor;
      return [...document.querySelectorAll<HTMLElement>("[data-stay], [data-bar]")].flatMap((bar) => {
        const style = getComputedStyle(bar), edge = [style.borderLeftWidth, style.borderRightWidth].findIndex((width) => width !== "0px");
        return [
          ...(ratio(paint(ground, style.backgroundColor, style.color), paint(ground, style.backgroundColor)) < 4.5 ? [`words ${bar.textContent}`] : []),
          ...(edge >= 0 && ratio(paint(ground, [style.borderLeftColor, style.borderRightColor][edge]), paint(ground)) < 3 ? [`edge ${bar.textContent}`] : []),
        ];
      });
    });
    expect(low, dark ? "dark" : "light").toEqual([]);
  }
});

test("computer: an empty hour on a therapist's line opens the calendar with a booking there, from now on only", async ({ page }) => {
  await page.setViewportSize(SIZES.computer);
  await open(page);
  await page.clock.setFixedTime(new Date("2026-11-12T14:20:00+07:00"));
  await page.reload();
  const hour = (who: string, time: string) => page.locator(`[data-therapist="${who}"][data-place][data-time="${time}"]`), link = (who: string, time: string) => page.locator(`a[data-therapist="${who}"][data-place][data-time="${time}"]`);
  await expect(hour("fxstaff1", "13:00")).toHaveCount(1);
  // Mali works 14:00 to 15:15 and is free at 16:00; Ploy is free in this hour, from the next quarter on.
  await expect(hour("fxstaff2", "14:00")).toHaveCount(1);
  await expect(link("fxstaff2", "14:00")).toHaveCount(0);
  await expect(link("fxstaff2", "15:00")).toHaveCount(0);
  await expect(link("fxstaff2", "16:00")).toHaveAttribute("href", "/admin/staff/calendar?date=2026-11-12&staff=fxstaff2&at=16%3A00&new=1");
  await expect(page.locator("a[data-place][data-time^='13']")).toHaveCount(0);
  const plus = link("fxstaff2", "16:00").locator("span");
  await expect(plus).toHaveCSS("opacity", "0");
  await link("fxstaff2", "16:00").hover();
  await expect(plus).toHaveCSS("opacity", "1");
  await shot(page, "hour-hover");
  // Farid's words reach past the end of the massage: they still open it, and what is empty beside them is the hour's.
  await page.getByRole("link", { name: /^14:00 to 15:00: Farid Holm/ }).getByText("Farid Holm").click({ trial: true });
  await link("fxstaff2", "16:00").click({ trial: true });
  // The keyboard goes from bar to bar, not through every hour; "New massage" is its way in.
  expect(await page.locator("a[data-place]").evaluateAll((all) => all.every((one) => one.getAttribute("tabindex") === "-1" && one.getAttribute("aria-hidden") === "true"))).toBe(true);
});

test("phone: a finger on an empty hour opens nothing", async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: SIZES.phone, hasTouch: true, isMobile: true, timezoneId: "Asia/Bangkok" })).newPage();
  await open(page);
  await board(page).click();
  const empty = page.locator("a[data-place]").first();
  await expect(empty).toHaveCSS("pointer-events", "none");
  await empty.scrollIntoViewIfNeeded();
  const before = page.url(), place = (await empty.boundingBox())!;
  await page.touchscreen.tap(place.x + place.width / 2, place.y + place.height / 2);
  await page.waitForTimeout(300);
  expect([page.url(), await page.evaluate(() => document.body.dataset.navigation)]).toEqual([before, undefined]);
  await page.context().close();
});

for (const [size, viewport] of Object.entries({ ...SIZES, tablet: { width: 820, height: 1180 } })) test(`${size}: what is left of the month before is one line that opens its rows`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await open(page);
  const month = page.getByRole("region", { name: "Left of October" });
  const line = month.getByRole("button", { name: "October: 6 things left" });
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await expect(month.getByRole("listitem")).toHaveCount(0);
  await line.click();
  await expect(month.getByRole("link")).toHaveText([
    "3 visits still open", "2 bills not paid", "Staff pay not marked as paid", "Stock not counted: Koh Samui, Tideglass Pool Residence at Chaweng Beach", "100+ items without a cost", "1 day the drawer wasn't counted",
  ]);
  await expect(month.getByRole("link", { name: /visits still open/ })).toHaveAttribute("href", "/admin/staff/calendar?date=2026-10-28&scope=open");
  await expect(month.getByRole("link", { name: /drawer/ })).toHaveAttribute("href", "/admin/cash-count?day=2026-10-04");
  await fits(page);
  if (size === "phone") expect(await small(page)).toEqual([]);
  for (const dark of [false, true]) {
    await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
    await shot(page, `month-${size}-${dark ? "dark" : "light"}`);
  }
  await month.getByRole("button", { name: "4 done" }).click();
  await expect(month.getByRole("listitem").filter({ hasText: "Every sold line has a seller" })).toBeVisible();
});

test("the month's line goes when all is done, after the 20th, and is never asked for who isn't the owner", async ({ page }) => {
  const line = page.getByRole("button", { name: /^October: / });
  await open(page, "?month=done");
  // Once it is known to be done, not even its room is kept.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("today-month-done"))).toBe("2026-10");
  await expect(line).toHaveCount(0);
  await open(page, "?who=manager");
  await expect(page.getByRole("region", { name: "Waiting for you" }).getByRole("listitem").first()).toBeVisible();
  await expect(line).toHaveCount(0);
  await page.clock.setFixedTime(new Date("2026-11-21T10:00:00+07:00"));
  await page.goto("/tests/browser/today.html");
  await expect(page.getByRole("region", { name: "Waiting for you" }).getByRole("listitem").first()).toBeVisible();
  await expect(line).toHaveCount(0);
});
