import { expect, test, type Page } from "@playwright/test";
import { goToStep, step as stepOf } from "./customer-visit/steps";

/* What someone does while a save is on its way, or leaves half typed: none of it is lost without a word. */
type Fixture = {
  as: (person: string, href?: string) => void;
  customers: Record<string, string>;
  visitsToday: () => Promise<{ visit: string; name: string }[]>;
  write: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};
type Holder = { visitFixture: Fixture };
const at = (as: string, path: string, more = "") => `/tests/browser/customer-visit.html?switches=all&as=${as}${more}&path=${encodeURIComponent(path)}`;
const WIDE = { width: 1280, height: 900 }, PHONE = { width: 390, height: 844 };

/** Holds every request naming `name` until `release()`. */
async function hold(page: Page, name: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const sent: string[] = [];
  await page.route("**/*", async (route) => {
    const text = route.request().postData();
    if (!text?.includes(`"${name}"`)) return route.fallback();
    sent.push(text);
    await gate;
    await route.continue();
  });
  return { release, sent };
}
const discard = (page: Page) => page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
const mapCard = (page: Page) => page.getByRole("region", { name: "Body map" }).first();
const focusSpots = (page: Page) => mapCard(page).getByRole("group", { name: "Focus", exact: true }).getByRole("button");
async function confirmMap(page: Page) {
  await page.getByRole("button", { name: "Save map", exact: true }).click({ timeout: 60_000 });
  await expect(stepOf(page, /Body map/)).toContainText("Done");
}

test("a note takes no more words while it is saved", async ({ page }) => {
  await page.goto(at("therapist", "/admin/customers/nicha", "&shell=off"));
  await confirmMap(page);
  for (const status of ["in_service", "completed"]) await page.evaluate(async (next) => {
    const fixture = (window as unknown as Holder).visitFixture;
    const appointmentId = (await fixture.visitsToday()).find((item) => item.name === "Nicha Sutham")!.visit.slice(2);
    fixture.as("owner");
    await fixture.write("services/commands/updateAppointmentStatus:updateAppointmentStatus", { appointmentId, status: next });
    fixture.as("therapist", `/admin/customers/${fixture.customers.nicha}`);
  }, status);
  const box = page.getByLabel("Anything else");
  await box.fill("Neck was tight.", { timeout: 30_000 });
  const net = await hold(page, "visits/care:saveNote");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();
  // Neither in the box nor as shortcuts of the page: "c" would open Compare.
  await page.keyboard.type(" Allergic to almond oil, use coconut.", { delay: 80 });
  await expect(box).toHaveValue("Neck was tight.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  net.release();
  await expect(stepOf(page, /Note/)).toContainText("Done");
});

test("the body map takes no more marks while it is saved, and asks before marks are left", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("therapist", "/admin/customers/nicha"));
  await confirmMap(page);
  await mapCard(page).locator("[data-zone='back:sho-R']").click();
  const marked = await focusSpots(page).allTextContents();
  // Another tab asks first, and keeps the marks.
  await page.getByRole("navigation", { name: "Customer page" }).getByRole("link", { name: "Files" }).click();
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(focusSpots(page)).toHaveText(marked);
  // A panel over the page with nothing typed in it closes without a question: the marks stay where they are.
  await page.getByRole("button", { name: "Form", exact: true }).click();
  const forms = page.getByRole("dialog", { name: "Fill in a form" });
  await expect(forms).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(forms).toBeHidden();
  await expect(discard(page)).toHaveCount(0);
  await expect(focusSpots(page)).toHaveText(marked);
  const net = await hold(page, "visits/care:saveMap");
  await mapCard(page).getByRole("button", { name: "Save body map" }).click();
  await expect(mapCard(page).getByRole("button", { name: "Saving…" })).toBeVisible();
  const spot = (await mapCard(page).locator("[data-zone='back:calf-L']").first().boundingBox())!;
  await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await expect(focusSpots(page)).toHaveText(marked);
  net.release();
  await expect(mapCard(page).getByRole("button", { name: /Saving|Save body map/ })).toHaveCount(0);
  await expect(focusSpots(page)).toHaveText(marked);
});

test("a new customer is made once, also when linking them is slow or fails", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers?scope=today"));
  await page.getByRole("button", { name: /^Link customer to/ }).first().click({ timeout: 60_000 });
  const dialog = page.getByRole("dialog", { name: "Link customer" });
  await dialog.getByRole("button", { name: "New customer" }).click();
  await dialog.getByLabel("Name").fill("Zed Walker");
  const made: string[] = [], linked: string[] = [];
  await page.route("**/*", async (route) => {
    const text = route.request().postData() ?? "";
    if (text.includes('"visits/day:createCustomer"')) made.push(text);
    if (!text.includes('"visits/day:linkCustomer"')) return route.fallback();
    linked.push(text);
    // The first try is lost on the way.
    if (linked.length === 1) { await new Promise((resolve) => setTimeout(resolve, 500)); return route.abort(); }
    return route.fallback();
  });
  const add = dialog.getByRole("button", { name: "Add customer" });
  await add.click();
  await expect.poll(() => linked.length).toBe(1);
  await expect(add).toBeDisabled();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await add.click();
  await expect(dialog).toBeHidden();
  expect(made).toHaveLength(1);
  expect(linked).toHaveLength(2);
});

test("a late save closes only what it was saved from", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("therapist", "/admin/customers/nicha", "&shell=off"));
  await page.getByRole("button", { name: "Save map", exact: true }).waitFor({ timeout: 60_000 });
  const net = await hold(page, "visits/visit:skipStep");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await goToStep(page, /Note/);
  await page.getByLabel("Anything else").fill("typed ahead");
  net.release();
  await expect(stepOf(page, /Body map/)).toContainText("Skipped");
  await expect(page.getByRole("heading", { level: 2, name: "Note" })).toBeVisible();
  await expect(page.getByLabel("Anything else")).toHaveValue("typed ahead");
});

test("a late note leaves the form that is open by then", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers/somchai", "&shell=off"));
  await page.locator('button[data-quick][data-key="n"]').click({ timeout: 60_000 });
  const sheet = page.getByRole("dialog", { name: "Note" });
  await sheet.getByRole("group", { name: "Tap what fits" }).getByRole("button").first().click();
  const net = await hold(page, "visits/care:saveNote");
  await sheet.getByRole("button", { name: "Save note" }).click();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.locator('button[data-quick][data-key="f"]').click();
  await page.getByRole("dialog", { name: "Fill in a form" }).getByRole("listitem").first().getByRole("button").click();
  const form = page.getByRole("dialog", { name: "Form" });
  await expect(form.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  const saved = page.waitForResponse((response) => !!response.request().postData()?.includes('"visits/care:saveNote"'));
  net.release();
  await saved;
  await page.waitForTimeout(500);
  await expect(form).toBeVisible();
});

test("a half-typed warning or address is asked about before its panel closes", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto(at("owner", "/admin/customers/nicha", "&shell=off"));
  await page.getByRole("button", { name: /^\d+ warnings?$/ }).click({ timeout: 60_000 });
  const warnings = page.getByRole("dialog", { name: "Warnings" });
  await warnings.getByLabel("Warning", { exact: true }).fill("Fainted last time");
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(warnings.getByLabel("Warning", { exact: true })).toHaveValue("Fainted last time");
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Discard" }).click();
  await expect(warnings).toBeHidden();

  await page.locator('button[data-quick][data-key="c"]').click();
  const contact = page.getByRole("dialog", { name: "Contact" });
  await contact.getByRole("button", { name: "Edit phone or email" }).click();
  // Nothing typed: nothing asked.
  await page.keyboard.press("Escape");
  await expect(contact).toBeHidden();
  await page.locator('button[data-quick][data-key="c"]').click();
  await contact.getByRole("button", { name: "Edit phone or email" }).click();
  await contact.getByLabel("Email").fill("half.typed@example.com");
  await page.keyboard.press("Escape");
  await expect(discard(page)).toBeVisible();
});

for (const [size, viewport] of [["phone", PHONE], ["desktop", WIDE]] as const) test(`${size}: a customer without a visit has a name on every tab, and can be booked`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await page.goto(at("owner", "/admin/customers?scope=today"));
  await page.getByRole("button", { name: "New customer" }).click({ timeout: 60_000 });
  const dialog = page.getByRole("dialog", { name: "New customer" });
  await dialog.getByLabel("Name").fill("Yara Newcomer");
  await dialog.getByLabel("Phone").fill("+66 80 123 4567");
  await dialog.getByRole("button", { name: "Add customer" }).click();
  const tabs = page.getByRole("navigation", { name: "Customer page" });
  for (const tab of ["Visit", "Files", "Money", "Profile"]) {
    await tabs.getByRole("link", { name: tab }).click({ timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Yara Newcomer" })).toBeVisible();
  }
  await expect(page.getByText("No visits yet")).toBeVisible();
  await page.getByRole("button", { name: "Call or message" }).click();
  await expect(page.getByRole("dialog", { name: "Contact" }).getByText("ending 4567")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Book a visit" }).click();
  await expect(page.getByRole("dialog", { name: "Book a visit" }).getByText("Choose a service to see free times.")).toBeVisible();
});
