import { expect, test, type Page } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";
import { booked, calls, choice, held, moveBar, moveMain, openCard, openHotel, place, said, stay, stays, toast, undo } from "./helpers/stay-hand";

/*
 * A stay that exists, from its card on the hotel calendar: moved, longer, shorter, cancelled, nights blocked and a massage
 * booked beside it, each with an Undo that puts back what was there. "Today" is Thursday 12 Nov 2026.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

const LAGOON = "Lagoon Pool Villa, 13 November to 16 November, 3 nights, free, ฿36,000";
async function moveMaya(page: Page, extra = "", size: Parameters<typeof openHotel>[1] = "ipad") {
  await openHotel(page, size, extra);
  await (await openCard(page, "Maya Lin")).getByRole("button", { name: "Move", exact: true }).click();
  await expect(moveMain(page)).toHaveText("Tap an empty place");
}
const middle = async (page: Page, name: string) => { const box = (await stay(page, name).boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };

for (const size of ["ipad", "phone"] as const) {
  test(`Move shows where it fits, with the old and the new price, and Undo puts it back (${size})`, async ({ page }) => {
    await openHotel(page, size, "&tabbar&tells");
    const before = await booked(page, "Maya Lin"), t = new Taps(page);
    await t.tap(stay(page, "Maya Lin"), "Maya");
    await t.tap(page.getByRole("dialog", { name: "Booking for Maya Lin" }).getByRole("button", { name: "Move", exact: true }), "Move");
    await expect(said(page)).toContainText("Now Garden Villa, 12 to 15 Nov, ฿25,500.");
    await t.tap(place(page, LAGOON), "Lagoon");
    await expect(said(page)).toContainText("Price here is ฿36,000, was ฿25,500. Balance due ฿19,000 after it.");
    await expect(moveMain(page)).toHaveText(/Move to Lagoon Pool Villa.*13 to 16 Nov · ฿36,000/);
    // Its old place is still its own until it is saved.
    await expect(page.locator("[data-own-place]")).toHaveCount(1);
    expect(await booked(page, "Maya Lin")).toEqual(before);
    await t.tap(moveMain(page), "Move to Lagoon");
    await expect(toast(page)).toContainText("Maya moved to Lagoon Pool Villa, 13 to 16 Nov");
    expect(t.summary(), t.log.join("\n")).toMatchObject({ taps: 4, typed: 0 });
    expect(await calls(page, "editBooking")).toMatchObject([{ checkIn: "2026-11-13", checkOut: "2026-11-16", expectedPrice: { total: 3600000 }, notifyGuest: true, undoKey: expect.any(String) }]);
    await undo(page).click();
    await expect.poll(() => booked(page, "Maya Lin")).toEqual(before);
    await expect(moveBar(page)).toHaveCount(0);
  });
}

test("the old price can be kept, and the guest told or not", async ({ page }) => {
  await moveMaya(page, "&tells");
  await place(page, LAGOON).click();
  await page.getByRole("checkbox", { name: "Keep ฿25,500" }).check();
  await expect(moveMain(page)).toHaveText(/13 to 16 Nov · ฿25,500/);
  await expect(held(page)).toContainText("฿25,500");
  await page.getByRole("checkbox", { name: "Tell Maya by email" }).uncheck();
  await moveMain(page).click();
  await expect(toast(page)).toContainText("Maya moved");
  expect(await calls(page, "editBooking")).toMatchObject([{ priceOverride: { total: 2550000, reason: expect.stringContaining("Garden Villa") }, notifyGuest: false }]);
});

test("somebody who may not set a price sees the villa’s own, and can’t keep the old one", async ({ page }) => {
  await moveMaya(page, "&approve=no");
  await place(page, LAGOON).click();
  await expect(moveMain(page)).toHaveText(/฿36,000/);
  await expect(page.getByRole("checkbox", { name: /^Keep/ })).toHaveCount(0);
});

test("the registered guests go along, and a register this person can’t open stops the move", async ({ page }) => {
  await moveMaya(page, "&register=2");
  await place(page, LAGOON).click();
  await expect(moveBar(page)).toContainText("2 guests go to Lagoon Pool Villa. Their details and document numbers stay as they are.");
  await page.getByRole("switch", { name: "Move the registered guests too" }).click();
  await expect(moveMain(page)).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("switch", { name: "Move the registered guests too" }).click();
  await moveMain(page).click();
  await expect(toast(page)).toContainText("Maya moved");
  expect(await calls(page, "editBooking")).toMatchObject([{ moveGuests: true }]);

  await moveMaya(page, "&register=2&closed");
  await place(page, LAGOON).click();
  await expect(moveBar(page)).toContainText("on the guest register of a villa you can’t open");
  await expect(moveMain(page)).toHaveAttribute("aria-disabled", "true");
});

test("dragged to another villa it lands in the hand, with the price before anything is saved", async ({ page }) => {
  await openHotel(page, { width: 1280, height: 900 });
  const from = await middle(page, "Chen Wei"), to = (await page.getByRole("button", { name: "Tideglass Pool Residence, 21 November, free" }).boundingBox())!;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(moveMain(page)).toHaveText(/Move to Tideglass Pool Residence.*20 to 23 Nov · ฿25,500/);
  await expect(said(page)).toContainText("was ฿36,000");
  expect(await calls(page, "editBooking")).toEqual([]);
  await page.getByRole("button", { name: "What the colours mean" }).click();
  await expect(page.getByText("Where it is until you save")).toBeVisible();
  await page.keyboard.press("Escape");
  // Nothing typed is lost, so Escape is enough.
  await moveMain(page).press("Escape");
  await expect(moveBar(page)).toHaveCount(0);
});

test("a guest who is in the villa keeps the arrival: only the villa can change", async ({ page }) => {
  await openHotel(page);
  await page.evaluate(() => window.desk.changeStays((all) => all.filter((one) => one.guestName !== "Anna Schmidt" && one.guestName !== "Emma Wilson")));
  await (await openCard(page, "Lena Fischer")).getByRole("button", { name: "Move", exact: true }).click();
  await expect(said(page)).toContainText("The arrival stays, so only the villa can change");
  await expect(choice(moveBar(page), "Days")).toHaveCount(0);
  expect(await page.locator("[data-empty-place]").evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.from))).toEqual(["2026-11-11"]);
  await place(page, /^Lagoon Pool Villa, 11 November to 14 November/).click();
  await expect(moveMain(page)).toHaveText(/Move to Lagoon Pool Villa.*11 to 14 Nov/);
});

test("somebody else changes the stay while it is in the hand: it says so, and the save goes by the new one", async ({ page }) => {
  await moveMaya(page);
  await place(page, LAGOON).click();
  await expect(moveMain(page)).toContainText("฿36,000");
  await page.evaluate(() => window.desk.changeStays((all) => all.map((one) => one.guestName === "Maya Lin" ? { ...one, guests: 3, total: 2700000, revision: 2 } : one)));
  await expect(said(page)).toHaveText("Somebody just changed this stay. Now Garden Villa, 12 to 15 Nov, ฿27,000.");
  await expect(moveMain(page)).toContainText("Move to Lagoon Pool Villa");
  await moveMain(page).click();
  await expect(toast(page)).toContainText("Maya moved");
  expect(await calls(page, "editBooking")).toMatchObject([{ expectedRevision: 2, guests: 3 }]);
});

test("an Undo is refused when something newer sits there", async ({ page }) => {
  await moveMaya(page);
  await place(page, LAGOON).click();
  await moveMain(page).click();
  await expect(toast(page)).toContainText("Maya moved");
  await page.evaluate(() => window.desk.changeStays((all) => [...all, { ...all[2], _id: "fxbkg000901" as never, guestName: "Other Desk", propertyId: all.find((one) => one.guestName === "Maya Lin")!.propertyId.replace("1", "2") as never, checkIn: "2026-11-12", checkOut: "2026-11-14" }]));
  await undo(page).click();
  await expect(toast(page)).toContainText("Its old nights are taken now.");
  expect(await booked(page, "Maya Lin")).toMatchObject([{ checkIn: "2026-11-13" }]);
});

test("one more night is one tap, with its price; the arrival stays, and Undo takes it off", async ({ page }) => {
  await openHotel(page, "ipad", "&tells");
  const before = await booked(page, "Maya Lin"), t = new Taps(page);
  await t.tap(stay(page, "Maya Lin"), "Maya");
  const more = page.getByRole("button", { name: /^1 more night/ });
  await expect(more).toHaveText(/until 16 Nov.*฿8,500/);
  await t.tap(more, "1 more night");
  await expect(toast(page)).toContainText("Maya stays until 16 Nov, ฿8,500 more. Maya is told by email.");
  expect(t.summary()).toMatchObject({ taps: 2, typed: 0, scrolls: 0 });
  expect(await calls(page, "editBooking")).toMatchObject([{ checkIn: "2026-11-12", checkOut: "2026-11-16", expectedPrice: { total: 3400000 } }]);
  await undo(page).click();
  await expect.poll(() => booked(page, "Maya Lin")).toEqual(before);
});

test("when the next night is taken, the whole stay can go to another villa, each with its price", async ({ page }) => {
  await openHotel(page);
  const card = await openCard(page, "Chen Wei");
  const more = card.getByRole("button", { name: /^1 more night/ });
  await expect(more).toContainText("taken");
  await more.click();
  await expect(card).toContainText("Lagoon Pool Villa is taken by Priya Nair from 23 Nov. One stay can’t be in two villas, so the whole stay moves:");
  await card.getByRole("button", { name: /^Tideglass Pool Residence.*20 to 24 Nov.*฿34,000/ }).click();
  // Nothing is saved before the price was seen.
  expect(await calls(page, "editBooking")).toEqual([]);
  await expect(moveMain(page)).toHaveText(/Move to Tideglass Pool Residence.*20 to 24 Nov · ฿34,000/);
  await expect(said(page)).toContainText("Price here is ฿34,000, was ฿36,000 for 3 nights.");
  await moveMain(page).click();
  await expect(toast(page)).toContainText("Chen moved to Tideglass Pool Residence, 20 to 24 Nov");
  expect(await booked(page, "Chen Wei")).toMatchObject([{ checkIn: "2026-11-20", checkOut: "2026-11-24", total: 3400000 }]);
});

test("leaving early and cancelling say what happens to the money, and can be undone", async ({ page }) => {
  await openHotel(page);
  const lena = await booked(page, "Lena Fischer");
  await (await openCard(page, "Lena Fischer")).getByRole("button", { name: "More stay actions" }).click();
  await page.getByRole("menuitem", { name: /^Leaving early…/ }).click();
  const leaving = page.getByRole("dialog", { name: "Leaving early" });
  await expect(leaving).toContainText("cost");
  await leaving.getByRole("radio", { name: "Keep the payment" }).click();
  await leaving.getByRole("group", { name: "Reason" }).getByRole("button").first().click();
  await leaving.getByRole("button", { name: "Save new check-out" }).click();
  await expect(toast(page)).toContainText("Lena Fischer leaves on");
  await undo(page).click();
  await expect.poll(() => booked(page, "Lena Fischer")).toEqual(lena);

  const maya = await booked(page, "Maya Lin");
  await (await openCard(page, "Maya Lin")).getByRole("button", { name: "More stay actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel stay" }).click();
  await page.getByRole("dialog", { name: "Cancel this stay?" }).getByRole("button", { name: "Cancel stay" }).click();
  await expect(toast(page)).toContainText("Maya Lin’s stay is cancelled. ฿17,000 is kept.");
  await expect(stay(page, "Maya Lin")).toHaveCount(0);
  await undo(page).click();
  await expect.poll(() => booked(page, "Maya Lin")).toEqual(maya);
});

test("nights are blocked from the card, from the day they leave, and Undo opens them again", async ({ page }) => {
  await openHotel(page);
  await (await openCard(page, "Maya Lin")).getByRole("button", { name: "More stay actions" }).click();
  await page.getByRole("menuitem", { name: /^Block nights…/ }).click();
  const dialog = page.getByRole("dialog", { name: /Block/ });
  await expect(dialog).toContainText("Nov 15, 2026");
  await expect(dialog.getByRole("checkbox", { name: "Garden Villa" })).toBeChecked();
  await dialog.getByLabel("Reason").fill("Deep clean");
  await dialog.getByRole("button", { name: "Block dates", exact: true }).click();
  await expect(toast(page)).toContainText("Garden Villa");
  await expect(page.getByRole("button", { name: /^Blocked: Deep clean, Garden Villa/ })).toBeVisible();
  await undo(page).click();
  await expect(page.getByRole("button", { name: /^Blocked: Deep clean/ })).toHaveCount(0);
});

test("a massage from the card has the guest filled in, and Undo takes it off again", async ({ page }) => {
  await openHotel(page);
  const before = await page.evaluate(() => window.desk.appointments().filter((one) => one.status === "booked").length);
  await (await openCard(page, "Maya Lin")).getByRole("button", { name: "Book spa" }).click();
  const dialog = page.getByRole("dialog", { name: "Book spa" });
  await dialog.getByRole("group", { name: "Service" }).getByRole("button", { name: /^Hot stone 60/ }).click();
  await dialog.getByRole("button", { name: "15:00", exact: true }).click();
  await dialog.getByRole("button", { name: /^Book/ }).last().click();
  await expect(toast(page)).toContainText("Maya Lin: spa booked for");
  expect(await calls(page, "createAppointment")).toMatchObject([{ guestName: "Maya Lin", undoKey: expect.any(String) }]);
  await undo(page).click();
  await expect.poll(() => page.evaluate(() => window.desk.appointments().filter((one) => one.status === "booked").length)).toBe(before);
  expect((await stays(page)).length).toBeGreaterThan(5);
});
