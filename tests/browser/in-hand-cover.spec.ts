import { expect, test, type Page } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";
import { at, MALI, NOK, open, PLOY, saves, THAI } from "./helpers/in-hand";

/*
 * Time off over bookings, and who takes them over, on the desk fixture: time off, the plan and the saves run the real rules
 * (spa-desk-backend.ts). "Today" is Thursday 12 Nov 2026, 10:00 in Bangkok.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

type Visit = { staff: string; start: number; name: string; phone?: string; asked?: true; together?: string };
const visits = (page: Page, rows: Visit[]) => page.evaluate(({ rows, serviceId }) => window.desk.spa((spa) => {
  // Ken's massage began at 09:50: his therapist is there.
  spa.appointments.find((one) => one.guestName === "Ken Tanaka")!.status = "in_service";
  for (const { staff, start, name, phone = "", asked, together } of rows) Object.assign(spa.add({ staffId: staff as never, serviceId: serviceId as never, start, guestName: name, guestPhone: phone }), { ...(asked ? { askedStaffId: staff } : {}), ...(together ? { togetherId: together } : {}) });
}), { rows, serviceId: THAI });
const withWhom = (page: Page) => page.evaluate(() => Object.fromEntries(window.desk.appointments().filter((one) => one.status === "booked").map((one) => [one.guestName, one.staffId])));
const list = (page: Page) => page.getByTestId("cover-hand");
const head = (page: Page, name: string) => page.getByRole("button", { name: `${name}: break or time off` });
const NOK_TODAY: Visit[] = [
  { staff: NOK, start: at(12), name: "Ines Calder" }, { staff: NOK, start: at(14), name: "Jonas Perrin", asked: true, phone: "+66 81 555 0177" }, { staff: NOK, start: at(16), name: "Kaia Brook" },
];

for (const size of ["ipad", "phone"] as const) {
  test(`sick today: three taps and both that can keep their time are with others; Undo takes it back step by step (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    await visits(page, NOK_TODAY);
    const before = await withWhom(page), t = new Taps(page);
    await t.tap(head(page, "Nok"), "Nok");
    await t.tap(page.getByRole("button", { name: "Off today" }), "Off today");
    await expect(list(page)).toContainText("Nok is off today");
    await expect(list(page).getByRole("button", { name: /12:00.*Ines Calder.*goes to/ })).toBeVisible();
    await expect(list(page).getByRole("button", { name: /14:00.*Jonas Perrin.*Asked for Nok, ask first/ })).toBeVisible();
    await expect(list(page).getByRole("link", { name: "+66 81 555 0177" })).toHaveAttribute("href", "tel:+66 81 555 0177");
    await t.tap(page.getByTestId("cover-hand-main"), "Give to others");
    expect(t.summary()).toMatchObject({ taps: 3, typed: 0 });
    await expect(page.getByText(/bookings are with somebody else now, same time/)).toBeVisible();
    const after = await withWhom(page);
    expect(after["Ines Calder"]).not.toBe(NOK);
    expect(after["Kaia Brook"]).not.toBe(NOK);
    expect(after["Jonas Perrin"]).toBe(NOK);
    await expect(list(page).getByRole("button", { name: /Jonas Perrin/ })).toBeVisible();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(list(page).getByRole("button", { name: /Ines Calder/ })).toBeVisible();
    expect(await withWhom(page)).toEqual(before);
    // The time off itself: its own Undo is said again.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(list(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /need cover/ })).toHaveCount(0);
    expect(await withWhom(page)).toEqual(before);
  });
}

test("who asked for their therapist goes one by one: the bar opens with everything filled in, and the list comes back after", async ({ page }) => {
  await open(page, "ipad");
  await visits(page, NOK_TODAY.slice(1));
  // Nobody is free at 16:00, and who is with the guest at 14:00 is asked first.
  await visits(page, [PLOY, MALI].map((staff) => ({ staff, start: at(16), name: "Somebody Else" })));
  await head(page, "Nok").click();
  await page.getByRole("button", { name: "Off today" }).click();
  await expect(list(page).getByRole("button", { name: /Kaia Brook.*Nobody free then/ })).toBeVisible();
  await page.getByTestId("cover-hand-main").click();
  const move = page.getByTestId("move-hand");
  await expect(move).toContainText("Jonas");
  await expect(move.getByRole("status")).toHaveText("Jonas asked for Nok, so ask first. Was 14:00 with Nok.");
  await expect(page.getByTestId("move-hand-main")).toContainText("14:00 with Ploy");
  await page.getByTestId("move-hand-main").click();
  expect((await withWhom(page))["Jonas Perrin"]).toBe(PLOY);
  expect(await saves(page, "moveTogether")).toHaveLength(1);
  // The list comes back with who is left; on another day their own therapist is offered again.
  await expect(list(page)).toContainText("1 needs cover");
  await page.getByTestId("cover-hand-main").click();
  await expect(move).toContainText("Kaia");
  await expect(move.getByRole("status")).not.toHaveText("");
  await move.getByRole("button", { name: "Close without moving" }).click();
  await expect(list(page)).toContainText("Kaia Brook");
});

test("what still needs cover stays on the day row until nobody does, and opens its day", async ({ page }) => {
  await open(page, "ipad");
  await visits(page, [{ staff: NOK, start: at(12, 2), name: "Lior Vance" }, { staff: PLOY, start: at(12, 2), name: "Uma Ferris" }, { staff: MALI, start: at(12, 2), name: "Viggo Lake" }]);
  await page.getByRole("button", { name: "More for the calendar" }).click();
  await page.getByRole("menuitem", { name: "Add time off…" }).click();
  const off = page.getByRole("dialog", { name: "Add time off" });
  await off.getByRole("checkbox", { name: "Nok" }).check();
  await off.getByLabel("To", { exact: true }).click();
  await page.locator("[data-day='2026-11-15']").getByRole("button").first().click();
  await off.getByRole("button", { name: "Add time off" }).click();
  await expect(off).toContainText("1 booking needs cover:");
  await expect(off.getByRole("link", { name: /Lior Vance.*Nobody free then/ })).toBeVisible();
  await off.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "1 needs cover" }).click();
  await expect(list(page)).toContainText("Lior Vance");
  await expect(page.locator("[data-slot=event-calendar-day-column]").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Saturday 14 November 2026/ })).toBeVisible();
  // The booking says it on the calendar too, and says no more once its therapist is back.
  await expect(page.getByRole("button", { name: /^Lior Vance .*needs cover/ })).toBeVisible();
  await head(page, "Nok").click();
  await page.getByRole("button", { name: /^Change “Leave”/ }).click();
  await expect(page.getByRole("dialog", { name: /time off/i })).toBeVisible();
});

test("the link from Today and the roster opens the list on its day, and one of its bookings at once", async ({ page }) => {
  await open(page, "ipad", "&sick&cover=all&date=2026-11-12");
  await expect(list(page)).toContainText("2 need cover");
  await expect(list(page).getByRole("button", { name: /Ines Calder/ })).toBeVisible();
  await list(page).getByRole("button", { name: "Close, they still need cover" }).click();
  // Closed it stays closed, and the calendar still says so.
  await expect(list(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "2 need cover" })).toBeVisible();
  const id = await page.evaluate(() => window.desk.appointments().find((one) => one.guestName === "Kaia Brook")!._id);
  await open(page, "ipad", `&sick&cover=${id}&date=2026-11-12`);
  await expect(page.getByTestId("move-hand")).toContainText("Kaia");
  await page.getByRole("button", { name: "Close without moving" }).click();
  await expect(list(page)).toContainText("Ines Calder");
});

test("on a slow line the list never says that nobody needs cover while it still looks", async ({ page }) => {
  await open(page, "phone", "&tabbar&sick&late=1500");
  await page.getByRole("button", { name: "2 need cover" }).click();
  await expect(list(page).getByRole("status").first()).toHaveText("Looking who is free…");
  await expect(list(page)).toContainText("Who needs cover");
  await expect(list(page)).not.toContainText("Nobody");
  await expect(list(page).getByRole("button", { name: /Ines Calder/ })).toBeVisible();
});

test("time off from the roster opens with the people and days that are picked there", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-12T10:00:00+07:00"));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tests/browser/staff-roster.html?path=/admin/staff/roster&date=2026-11-12&staff=fxstaff1");
  await expect(page.getByRole("grid")).toBeVisible();
  await page.getByRole("button", { name: "Time off…", exact: true }).click();
  const off = page.getByRole("dialog", { name: "Add time off" });
  await expect(off.getByRole("checkbox", { name: "Malee" })).toBeChecked();
  await expect(off.getByLabel("From", { exact: true })).toContainText("12");
  await off.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("link", { name: "2 need cover" })).toHaveAttribute("href", "/admin/staff/calendar?date=2026-11-13&cover=all");
});
