import { expect, test, type Locator, type Page } from "@playwright/test";
import { goToStep, step as stepOf, steps } from "./customer-visit/steps";

/* The therapist's massage visit on the fixture (customer-visit.html): the app's real functions, invented people. */
const URL = "/tests/browser/customer-visit.html?switches=on&as=therapist&shell=off&path=/admin/customers/nicha";

type Fixture = {
  as: (person: string, href?: string) => void;
  customers: Record<string, string>;
  visitsToday: () => Promise<{ visit: string; name: string }[]>;
  write: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) errors.push(message.text()); });
  // A refusal is an error, except the next customer: that list isn't built yet.
  page.on("response", (response) => {
    if (response.status() >= 500) void response.text().then((text) => { if (!text.includes('"not_built"')) errors.push(text); }, () => {});
  });
  return errors;
}

/** The front desk's and the calendar's part: the massage starts, then finishes. */
async function massageMoves(page: Page, status: "in_service" | "completed") {
  await page.evaluate(async (next) => {
    const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture;
    const appointmentId = (await fixture.visitsToday()).find((item) => item.name === "Nicha Sutham")!.visit.slice(2);
    fixture.as("owner");
    await fixture.write("services/commands/updateAppointmentStatus:updateAppointmentStatus", { appointmentId, status: next });
    fixture.as("therapist", `/admin/customers/${fixture.customers.nicha}`);
  }, status);
}

const marked = (step: Locator, mark: "Focus" | "Avoid") => step.getByRole("group", { name: mark, exact: true }).getByRole("button");
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const width of [390, 768, 1280]) {
  test(`the therapist confirms last time's map with one more spot, chooses pressure and notes it at ${width} px`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const errors = watch(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(URL);
    const step = page.locator("section[aria-label='Body map']").filter({ has: page.getByRole("radiogroup", { name: "Mark as" }) }).first();
    const confirm = page.getByRole("button", { name: "Save map", exact: true });
    await expect(confirm).toBeVisible({ timeout: 30_000 });

    // Without a tap: last time's note and the map filled in from it; the button is on screen.
    await expect(page.getByText("Left shoulder tight, Liked slow stretching").first()).toBeVisible();
    // A phone folds the map into a line; one tap opens it.
    if (width === 390) await page.getByRole("button", { name: "Open the body map" }).click();
    await expect(marked(step, "Focus")).toHaveText(["Lower back", "Left shoulder"]);
    await expect(marked(step, "Avoid")).toHaveText(["Right knee"]);
    await expect(confirm).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`body-${width}.png`), fullPage: true });

    let taps = 0;
    await step.locator("[data-zone='back:sho-R']").click(); taps++;
    await expect(marked(step, "Focus")).toHaveText(["Left shoulder", "Right shoulder", "Lower back"]);
    await step.getByRole("group", { name: "Pressure" }).getByRole("button", { name: "Firm" }).click(); taps++;
    await confirm.click(); taps++;
    await expect(stepOf(page, /Body map/)).toContainText("Done");
    expect(taps).toBe(3);

    // One place to mark while this step is the one to do.
    await massageMoves(page, "in_service");

    await expect(page.getByRole("timer", { name: "Time left" })).toHaveText(/^(60|59):\d\d$/);
    await expect(page.getByRole("region", { name: "Pressure and scent" }).getByRole("button", { name: "Firm" })).toHaveAttribute("aria-pressed", "true");
    await massageMoves(page, "completed");
    const save = page.getByRole("button", { name: "Save note" });
    await expect(save).toBeVisible({ timeout: 20_000 });
    await expect(save).toBeInViewport();
    // Two taps, nothing typed.
    await page.getByRole("button", { name: "Neck tight", exact: true }).click();
    await save.click();
    await expect(stepOf(page, /Note/)).toContainText("Done");
    await page.screenshot({ path: info.outputPath(`after-${width}.png`), fullPage: true });
    expect(await fits(page)).toBeLessThanOrEqual(0);
    await expect(page.getByText(/Couldn.t (show|open|load|save)/)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("the body map is marked and confirmed with the keyboard only", async ({ page }) => {
  test.setTimeout(90_000);
  const errors = watch(page);
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(URL);
  const step = page.locator("section[aria-label='Body map']").filter({ has: page.getByRole("radiogroup", { name: "Mark as" }) }).first();
  await expect(page.getByRole("button", { name: "Save map", exact: true })).toBeVisible({ timeout: 30_000 });
  const press = async (name: string, within: Page | typeof step = step) => {
    const button = within.getByRole("button", { name, exact: true });
    await button.focus();
    await page.keyboard.press("Enter");
  };
  await press("Choose from a list");
  await step.getByRole("radio", { name: "Avoid" }).focus();
  await page.keyboard.press("Space");
  await press("Left calf");
  await expect(step.getByRole("button", { name: "Left calf, marked avoid" })).toBeVisible();
  // Read back to front, head to toe.
  await expect(marked(step, "Avoid")).toHaveText(["Left calf", "Right knee"]);
  await press("Remove left calf from avoid");
  await expect(step.getByRole("button", { name: "Left calf", exact: true })).toBeVisible();
  await press("Save map", page);
  await expect(stepOf(page, /Body map/)).toContainText("Done");
  expect(errors).toEqual([]);
});

for (const [width, theme] of [[390, "dark"], [768, "light"], [768, "dark"]] as const) {
  test(`a safety mark stays, the note survives a look elsewhere and can stay as a warning, ${width} px ${theme}`, async ({ page }, info) => {
    test.setTimeout(150_000);
    const errors = watch(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(URL);
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    const step = page.locator("section[aria-label='Body map']").filter({ has: page.getByRole("radiogroup", { name: "Mark as" }) }).first();
    await expect(page.getByRole("button", { name: "Save map", exact: true })).toBeVisible({ timeout: 30_000 });

    if (width === 390) await page.getByRole("button", { name: "Open the body map" }).click();

    // Focus is the chosen mark; the avoided knee stays avoided, also from its larger places.
    await step.locator("[data-zone='front:knee-R']").click();
    await expect(step.getByRole("alert").filter({ hasText: "Right knee is marked Avoid. Remove it first." })).toBeVisible();
    await expect(marked(step, "Avoid")).toHaveText(["Right knee"]);
    // A tap beside the drawn hand still marks that hand.
    await step.locator("rect[data-zone='back:hand-L']").click({ position: { x: 2, y: 26 } });
    await expect(step.getByRole("button", { name: "Remove left hand from focus" })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`map-${width}-${theme}.png`), fullPage: true });
    await page.getByRole("button", { name: "Save map", exact: true }).click();

    // The keyboard is on the title of the step that is now.
    await expect(page.getByRole("heading", { name: "Massage", level: 2 })).toBeFocused();
    await massageMoves(page, "in_service");
    await expect(page.getByRole("timer", { name: "Time left" })).toBeVisible();
    await massageMoves(page, "completed");
    await expect(page.getByRole("button", { name: "Save note" })).toBeVisible({ timeout: 20_000 });
    await page.getByLabel("Anything else").fill("Knee is still sore");

    // Another step, and back: the words are still there, and the body map card stayed.
    await goToStep(page, /Body map/);
    await goToStep(page, /Note/);
    await expect(page.getByLabel("Anything else")).toHaveValue("Knee is still sore");
    await expect(page.getByRole("region", { name: "Body map" }).first()).toBeVisible();
    await page.getByRole("switch", { name: "Keep as a warning at every visit" }).check();
    await page.screenshot({ path: info.outputPath(`note-${width}-${theme}.png`), fullPage: true });
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(stepOf(page, /Note/)).toContainText("Done");
    // The one on file, and the one just kept.
    await expect(page.getByRole("button", { name: "2 warnings" })).toBeVisible();
    // A saved step says who did it; "Change" opens it with what was written.
    await goToStep(page, /Note/);
    await page.getByRole("button", { name: "Change" }).click();
    await expect(page.getByLabel("Anything else")).toHaveValue("Knee is still sore");
    await expect(page.getByRole("switch", { name: "Keep as a warning at every visit" })).not.toBeChecked();
    await page.screenshot({ path: info.outputPath(`saved-${width}-${theme}.png`), fullPage: true });
    expect(await fits(page)).toBeLessThanOrEqual(0);
    await expect(page.getByText(/Couldn.t (show|open|load|save)/)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

for (const width of [390, 1280]) {
  test(`the pay step takes cash in Checkout and leads back to the same visit at ${width} px`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const errors = watch(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(URL.replace("as=therapist", "as=owner").replace("shell=off", "shell=on"));
    await goToStep(page, /Payment|Checkout|Pay/);
    const visit = new globalThis.URL(page.url()).searchParams.get("visit");
    await page.getByRole("button", { name: "Open checkout" }).click();
    const cash = page.getByRole("button", { name: /^Cash(?: ฿[\d,.]+)?$/ }).first();
    if (width === 390) await page.getByTestId("bar-cash").click();
    else await cash.click();
    await page.getByRole("button", { name: /^Confirm .*cash/ }).click();
    const back = page.getByRole("link", { name: /^Back to Nicha/ });
    await expect(back).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/admin\/receipt\/|path=%2Fadmin%2Freceipt|receipt/);
    await page.screenshot({ path: info.outputPath(`receipt-${width}.png`), fullPage: true });
    expect(await fits(page)).toBeLessThanOrEqual(0);
    await back.click();
    await expect(steps(page)).toBeVisible();
    const after = new globalThis.URL(page.url());
    expect(after.searchParams.get("visit") ?? visit).toBe(visit);
    await page.screenshot({ path: info.outputPath(`back-${width}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
