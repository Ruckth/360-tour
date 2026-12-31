import { expect, test, type Page } from "@playwright/test";

/** The stay sheet and its edit form while a stay changes or the guest leaves (?mode=edit&stay=…, booking-fixture.tsx). */
const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1280, height: 900 };

// The fixed clock below hands out the browser's own dates, not the resort's: without a zone the times are this computer's.
test.use({ timezoneId: "Asia/Bangkok" });

async function open(page: Page, stay: string, viewport = PHONE) {
  await page.setViewportSize(viewport);
  await page.clock.setFixedTime(new Date("2025-02-03T05:00:00Z"));
  await page.goto(`/tests/browser/index.html?mode=edit&stay=${stay}`);
  await expect(page.getByRole("heading", { name: "Anna Schmidt" })).toBeVisible();
}
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
/** Whether a tap in the middle of it lands on it, not on something drawn over it. */
const tappable = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).evaluate((el) => {
  const box = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
});

for (const [name, viewport] of [["phone", PHONE], ["computer", COMPUTER]] as const) {
  test(`one more night at the booked rate: scroll to the old and new total, night by night (${name})`, async ({ page }, info) => {
    await open(page, "rate", viewport);
    await page.getByRole("button", { name: "+1 night", exact: true }).click();
    const form = page.getByTestId("edit-booking-fields");
    const total = page.getByText("New total ฿43,500");
    await expect(total).toBeAttached();
    // The wheel (or a swipe) over the fields brings the total into view, above Save.
    await form.hover();
    await page.mouse.wheel(0, 3000);
    await expect(total).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("(was ฿34,000, +฿9,500)")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("stay-night-prices")).toContainText("4 booked nights at ฿8,500");
    await expect(page.getByTestId("stay-night-prices")).toContainText("1 new night at ฿9,500");
    // At every scroll position Save is what a tap on Save hits: the price switch no longer lies over it.
    for (const top of [0, 100, 200, 300, 400, 600]) {
      await form.evaluate((el, y) => { el.scrollTop = y; }, top);
      expect(await tappable(page, "Save changes"), `Save at ${top}`).toBe(true);
    }
    await noSidewaysScroll(page);
    await form.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.screenshot({ path: info.outputPath(`night-prices-${name}.png`) });
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-submission", /"checkOut":"2025-02-04".*"expectedPrice":\{"total":4350000/);
  });

  test(`one more night on an agreed price is asked, never free by accident (${name})`, async ({ page }, info) => {
    await open(page, "custom", viewport);
    await page.getByRole("button", { name: "+1 night", exact: true }).click();
    await expect(page.getByText("What does the extra night cost?")).toBeInViewport();
    const add = page.getByRole("textbox", { name: "Add 1 night (THB)" });
    await expect(add).toHaveValue("10500");
    await expect(page.getByRole("radio", { name: "Add 1 night (THB)" })).toBeChecked();
    await page.screenshot({ path: info.outputPath(`extra-night-${name}.png`) });
    await page.getByRole("radio", { name: "Keep ฿42,000 for the whole stay" }).check();
    await expect(page.getByText("Price unchanged: ฿42,000")).toBeAttached();
    await add.fill("9500");
    await expect(page.getByText("New total ฿51,500")).toBeAttached();
    await noSidewaysScroll(page);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-submission", /"priceOverride":\{"total":5150000,"reason":"Long stay"\}/);
  });

  test(`check-out with money due: how much, payment first, or out with a reason (${name})`, async ({ page }, info) => {
    await open(page, "owing", viewport);
    await expect(page.getByRole("region", { name: "Balance due" })).toContainText("฿29,400");
    await page.getByRole("button", { name: "Record check-out" }).click();
    const dialog = page.getByRole("dialog", { name: "฿29,400 still due" });
    await expect(dialog.getByRole("button", { name: "Take payment" })).toBeVisible();
    const anyway = dialog.getByRole("button", { name: "Check out anyway" });
    await expect(anyway).toBeDisabled();
    await page.screenshot({ path: info.outputPath(`check-out-due-${name}.png`) });
    await dialog.getByRole("button", { name: "Pays by bank transfer" }).click();
    await anyway.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Check-out recorded.")).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute("data-submission", /"status":"checked_out","reason":"Pays by bank transfer"/);
  });

  test(`Take payment names a visit still booked that its bill asks for (${name})`, async ({ page }, info) => {
    await open(page, "ahead", viewport);
    const balance = page.getByRole("region", { name: "Balance due" });
    await expect(balance).toContainText("฿27,900");
    await expect(balance.getByRole("button", { name: "Take payment ฿29,100" })).toBeVisible();
    await expect(balance.getByText("฿1,200 of it: Facial 45 4 Feb, still booked.")).toBeVisible();
    await noSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath(`booked-ahead-${name}.png`) });
    await page.getByRole("button", { name: "Record check-out" }).click();
    const dialog = page.getByRole("dialog", { name: "฿27,000 still due" });
    await expect(dialog.getByRole("button", { name: "Take payment ฿29,100" })).toBeVisible();
    await expect(dialog.getByText("฿2,100 of it: Thai massage 60 3 Feb, Facial 45 4 Feb, still booked.")).toBeVisible();
    await page.screenshot({ path: info.outputPath(`booked-at-check-out-${name}.png`) });
  });

  test(`check-out asks whether a visit still booked was done, both answers in place (${name})`, async ({ page }, info) => {
    await open(page, "unmarked", viewport);
    await page.getByRole("button", { name: "Record check-out" }).click();
    const dialog = page.getByRole("dialog", { name: "Record check-out" });
    await expect(dialog.getByText("Thai massage 60 2 Feb: done or no-show?")).toBeVisible();
    // No amount is named, and the visit later today isn't asked about.
    await expect(dialog).not.toContainText(/฿|Facial/);
    await expect(dialog.getByRole("button", { name: "No-show" })).toBeVisible();
    await noSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath(`done-or-no-show-${name}.png`) });
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("dialog", { name: "฿900 still due" })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`done-then-due-${name}.png`) });
  });
}

test("nights held for a guest who hasn't started to pay say until when", async ({ page }, info) => {
  await open(page, "held");
  await expect(page.getByText("Held for the guest until 12:32 · 32 min left")).toBeVisible();
  await expect(page.getByText("Guest paying")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("held-phone.png") });
});

test("a colleague's note is followed until typing starts, then both are shown", async ({ page }, info) => {
  await open(page, "rate");
  const box = page.getByLabel("Notes (staff only)");
  const save = (text: string) => page.evaluate((note) => (window as unknown as { fixtureNote: (text: string) => void }).fixtureNote(note), text);
  await save("Allergic to nuts");
  await expect(box).toHaveValue("Allergic to nuts");
  await box.fill("Extra towels");
  await save("Allergic to nuts and eggs");
  const clash = page.getByRole("alert").filter({ hasText: "Note changed just now" });
  await expect(clash).toContainText("Allergic to nuts and eggs");
  await expect(box).toHaveValue("Extra towels");
  await clash.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("note-changed-phone.png") });
  await page.getByRole("button", { name: "Keep both" }).click();
  await page.getByRole("button", { name: "Save notes" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-submission", /"notes":"Allergic to nuts and eggs\\nExtra towels"/);
  await expect(page.getByText("Notes saved.")).toBeVisible();
});

test("a guest paying on the website is said, with when the dates are free again", async ({ page }, info) => {
  await open(page, "paying");
  await expect(page.getByText("Guest paying on the website · free again 12:32 if unpaid")).toBeVisible();
  await expect(page.getByText("32 min left")).toBeVisible();
  await page.screenshot({ path: info.outputPath("guest-paying-phone.png") });
});

test("the final nightly rate shows its whole sum before it is saved", async ({ page }, info) => {
  await open(page, "final");
  await page.getByLabel("Final nightly rate (THB)").fill("10000");
  await expect(page.locator("#stay-final-sum")).toHaveText("฿10,000 × 4 − ฿4,200 discount = ฿35,800 · paid ฿6,000 · due ฿29,800Code STAY4200: −฿4,200");
  await page.locator("#stay-final-sum").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("final-rate-phone.png") });
  // Above ฿10,500 the direct price saves more: the code gives nothing, and staff read why before they save.
  await page.getByLabel("Final nightly rate (THB)").fill("11000");
  await expect(page.locator("#stay-final-sum")).toContainText("Code STAY4200 not applied: the direct discount is higher");
  await noSidewaysScroll(page);
  await page.screenshot({ path: info.outputPath("final-rate-code-not-applied-phone.png") });
});

for (const [name, viewport] of [["phone", PHONE], ["computer", COMPUTER]] as const) {
  test(`extras of the stay are on its sheet and in what it owes (${name})`, async ({ page }, info) => {
    await open(page, "extras", viewport);
    const extras = page.getByRole("region", { name: "Extras" });
    await expect(extras).toContainText("Breakfast × 8");
    await expect(extras).toContainText("One guest has a nut allergy");
    await expect(extras).toContainText("30 Jan, 14:30 · XY 208");
    await expect(extras.getByRole("listitem").filter({ hasText: "Breakfast" }).getByRole("link", { name: "Not paid · Order #12" })).toHaveAttribute("href", /order=bill-12/);
    // Balance due is what the unpaid rows with an amount add up to: a company's dinner has none and says who pays.
    await expect(page.getByRole("region", { name: "Balance due" })).toContainText("฿1,950");
    const row = (text: string) => extras.getByRole("listitem").filter({ hasText: text });
    await expect(row("Beach dinner × 2")).toContainText("To be paid by Example Travel Company · Order #13");
    await expect(row("Beach dinner × 2")).not.toContainText("฿");
    // Owed by the stay, on a bill in another name: staff read whose.
    await expect(row("Flowers")).toContainText("฿200");
    await expect(row("Flowers")).toContainText("Not paid, on the bill of Example Travel Company · Order #14");
    await expect(row("For another stay")).toContainText("฿350");
    await expect(row("For another stay")).toContainText("Not paid · Order #12");
    await noSidewaysScroll(page);
    await extras.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`stay-extras-${name}.png`) });
  });

  test(`a stay with too many bills to count says so, and check-out asks first (${name})`, async ({ page }, info) => {
    await open(page, "many", viewport);
    await expect(page.getByText("There may be more to pay: too many visits or open bills to count them all.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Extras" })).toContainText("Too many bills to show all extras here.");
    await page.getByRole("button", { name: "Record check-out" }).click();
    const dialog = page.getByRole("dialog", { name: "Record check-out" });
    await expect(dialog).toContainText("This stay may still owe money");
    await expect(dialog.getByRole("button", { name: "Orders checked, nothing owed" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Check out anyway" })).toBeDisabled();
    await noSidewaysScroll(page);
    await page.screenshot({ path: info.outputPath(`check-out-not-counted-${name}.png`) });
  });
}
