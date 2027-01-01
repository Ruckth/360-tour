import { expect, test, type Locator, type Page } from "@playwright/test";

const EDITOR = "/tests/browser/property-editor.html?typing&status=draft&path=/admin/properties/fxproperty000001";
const field = (page: Page, label: string) => page.getByLabel(label, { exact: true }).first();
const colleague = (page: Page, patch: object) => page.evaluate((detail) => window.dispatchEvent(new CustomEvent("fixture-colleague", { detail })), patch);
/** Types after what the box already holds, one key at a time. */
async function add(box: Locator, text: string) {
  await box.click();
  // Select all, then collapse: the caret is at the very end on every system, in every kind of box.
  await box.press("ControlOrMeta+a");
  await box.press("ArrowRight");
  await box.pressSequentially(text);
}
const submission = (page: Page) => page.evaluate(() => JSON.parse(document.body.dataset.submission ?? "null") as Record<string, unknown> | null);

for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]] as const) {
  test.describe(`villa form, typed key by key (${size})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(EDITOR);
    });

    test("a price and a discount keep every key, and save what was typed", async ({ page }) => {
      const price = field(page, "Price per night (฿), incl. VAT and service charge");
      await add(price, ".05");
      await expect(price).toHaveValue("8500.05");
      const discount = field(page, "Direct discount (%)");
      await add(discount, ".05");
      await expect(discount).toHaveValue("15.05");
      await page.getByRole("button", { name: "Save", exact: true }).first().click();
      await expect.poll(() => submission(page)).toMatchObject({ pricePerNight: 850005, directDiscountPercent: 1505 });
    });

    test("spaces and new lines stay while typing", async ({ page }) => {
      const name = field(page, "Name");
      await add(name, " Two");
      await expect(name).toHaveValue("Tideglass Pool Residence Two");
      const tagline = field(page, "Tagline");
      await add(tagline, " and beach");
      await expect(tagline).toHaveValue("Private pool above the bay and beach");
      const description = field(page, "Description");
      await add(description, " Sea view.");
      await expect(description).toHaveValue("Above the bay. Sea view.");
      const amenities = field(page, "Amenities (one per line)");
      await add(amenities, "\nRain shower");
      await expect(amenities).toHaveValue("WiFi\nRain shower");
    });

    test("a translation box keeps every key", async ({ page }) => {
      const tagline = page.locator("#tr-tagline");
      await add(tagline, " ริมทะเล");
      await expect(tagline).toHaveValue("สระส่วนตัว ริมทะเล");
      const amenities = page.locator("#tr-amenities");
      await add(amenities, "\nRain shower");
      await expect(amenities).toHaveValue("WiFi\nRain shower");
    });

    test("a colleague's save in the middle of typing changes only what I haven't touched", async ({ page }) => {
      const tagline = field(page, "Tagline");
      await add(tagline, " and ");
      await colleague(page, { tagline: "Quiet bay", bathrooms: 3 });
      await expect(field(page, "Bathrooms")).toHaveValue("3");
      await tagline.pressSequentially("beach");
      await expect(tagline).toHaveValue("Private pool above the bay and beach");
      await expect(page.getByText("Someone else also changed: Tagline.")).toBeVisible();
      await page.getByRole("button", { name: "Reload & keep my edits" }).click();
      await expect(tagline).toHaveValue("Private pool above the bay and beach");
      await page.getByRole("button", { name: "Save", exact: true }).first().click();
      await expect.poll(() => submission(page)).toMatchObject({ tagline: "Private pool above the bay and beach" });
    });

    test("a colleague saving the same words doesn't tidy my box under my fingers", async ({ page }) => {
      const description = field(page, "Description");
      await add(description, " Sea view. ");
      await colleague(page, { description: "Above the bay. Sea view.", area: 130 });
      await expect(field(page, "Area (m²)")).toHaveValue("130");
      await description.pressSequentially("Quiet.");
      await expect(description).toHaveValue("Above the bay. Sea view. Quiet.");
      const price = field(page, "Price per night (฿), incl. VAT and service charge");
      await add(price, ".");
      await colleague(page, { pricePerNight: 850000, area: 140 });
      await price.pressSequentially("05");
      await expect(price).toHaveValue("8500.05");
    });

    test("an arrow label I am typing is not replaced", async ({ page }) => {
      await page.goto(`${EDITOR}&tab=tourScenes`);
      // A room is one row until it is opened.
      await page.getByRole("button", { name: "1. Living deck", exact: true }).click();
      await page.locator("summary", { hasText: "exact hotspot positions" }).first().click();
      const label = page.getByLabel("Hotspot label").first();
      await add(label, " ");
      await colleague(page, { arrows: [{ id: "a1", label: "Lagoon", targetRoomSlug: "pool", position: [0, 0, -10] }] });
      await label.pressSequentially("deck");
      await expect(label).toHaveValue("Pool deck");
    });
  });
}
