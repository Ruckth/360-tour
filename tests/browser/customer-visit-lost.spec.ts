import { expect, test, type Page } from "@playwright/test";
import { goToStep, step as stepOf } from "./customer-visit/steps";

/* Photos, drawings and papers: what is still on its way, or half typed, is never left out without a word. */
const at = (as: string, path: string, more = "") => `/tests/browser/customer-visit.html?switches=all&as=${as}${more}&path=${encodeURIComponent(path)}`;
const WIDE = { width: 1280, height: 900 };

/** Holds every request naming `name` until `release()`. */
async function hold(page: Page, name: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/*", async (route) => {
    if (!route.request().postData()?.includes(`"${name}"`)) return route.fallback();
    await gate;
    await route.continue();
  });
  return release;
}
/** An invented picture: a shape on a colour. */
async function picture(page: Page, name: string, hue = 200) {
  const data = await page.evaluate((colour) => {
    const canvas = document.createElement("canvas");
    canvas.width = 480; canvas.height = 640;
    const context = canvas.getContext("2d")!;
    context.fillStyle = `hsl(${colour} 40% 70%)`; context.fillRect(0, 0, 480, 640);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1]!;
  }, hue);
  return { name, mimeType: "image/jpeg", buffer: Buffer.from(data, "base64") };
}
const discard = (page: Page) => page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
const camera = (page: Page) => page.getByRole("dialog", { name: "Take photos" });
const toSave = (page: Page) => camera(page).getByRole("list", { name: "Photos to save" }).getByRole("listitem");
async function openCamera(page: Page) {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers/somchai?tab=files"));
  await page.getByRole("button", { name: "Take photos" }).click({ timeout: 60_000 });
}

/** The owner on Somchai's page, who agreed to health records and has one set of vital signs. */
async function somchaiAgreed(page: Page) {
  await page.goto(at("owner", "/admin/customers/somchai", "&shell=off"));
  await expect(page.getByRole("heading", { level: 1, name: /Somchai/ })).toBeVisible({ timeout: 60_000 });
  await page.evaluate(async () => {
    const { customers, write } = (window as unknown as { visitFixture: { customers: Record<string, string>; write: (name: string, args: object) => Promise<unknown> } }).visitFixture;
    const customerId = customers.somchai;
    await write("visits/health:consent", { customerId, state: "agreed", wordingVersion: "2026-12-draft-1", language: "en", how: "said_in_person", seen: null, operationKey: "yes" });
    await write("visits/health:saveResult", {
      customerId, kind: "vitals", date: "2026-12-02", source: "typed", operationKey: "vitals",
      values: [{ key: "sys", label: "sys", value: 131, unit: "mmHg" }, { key: "dia", label: "dia", value: 84, unit: "mmHg" }],
    });
  });
}

test("photos still being made ready are waited for before a save", async ({ page }) => {
  // As a phone does with large ones: each takes a while.
  await page.addInitScript(() => {
    const quick = window.createImageBitmap.bind(window) as (...args: unknown[]) => Promise<ImageBitmap>;
    window.createImageBitmap = (async (...args: unknown[]) => { await new Promise((resolve) => setTimeout(resolve, 1200)); return quick(...args); }) as typeof window.createImageBitmap;
  });
  await openCamera(page);
  await camera(page).locator("input[type=file]").setInputFiles([await picture(page, "one.jpg", 20), await picture(page, "two.jpg", 120), await picture(page, "three.jpg", 220)]);
  await expect(toSave(page)).toHaveCount(1);
  await expect(camera(page).getByRole("button", { name: /^Save/ })).toBeDisabled();
  await expect(camera(page).getByRole("status").filter({ hasText: "photos ready" })).toBeVisible();
  await camera(page).getByRole("button", { name: "Save 3 photos" }).click();
  await expect(camera(page)).toBeHidden();
  await expect(page.locator("button[data-file]")).toHaveCount(3, { timeout: 30_000 });
});

test("photos that can't be read leave their place to the next, and never lock the camera", async ({ page }) => {
  await openCamera(page);
  const broken = Array.from({ length: 12 }, (_, index) => ({ name: `broken-${index}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from("not a picture") }));
  await camera(page).locator("input[type=file]").setInputFiles([...broken, await picture(page, "good.jpg"), await picture(page, "fine.jpg", 40)]);
  await expect(camera(page).getByRole("alert")).toContainText("broken-11.jpg");
  await camera(page).getByRole("button", { name: "Save 2 photos" }).click();
  await expect(page.locator("button[data-file]")).toHaveCount(2, { timeout: 30_000 });
});

test("a drawing takes no more lines while it is saved, and half-typed details are asked about", async ({ page }) => {
  await openCamera(page);
  await camera(page).locator("input[type=file]").setInputFiles([await picture(page, "one.jpg")]);
  await camera(page).getByRole("button", { name: "Save photo" }).click();
  await page.locator("button[data-file]").first().click({ timeout: 30_000 });
  const viewer = page.getByRole("dialog", { name: /Back photo/ });
  await viewer.getByRole("button", { name: "Draw on this photo" }).click();
  const pad = (await viewer.getByRole("application", { name: "Draw here" }).boundingBox())!;
  const line = async (from: number) => {
    await page.mouse.move(pad.x + pad.width * from, pad.y + pad.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(pad.x + pad.width * (from + 0.2), pad.y + pad.height * 0.6, { steps: 6 });
    await page.mouse.up();
  };
  const lines = viewer.locator("svg[viewBox$=' 1000'] polyline");
  await line(0.1);
  await expect(lines).toHaveCount(1);
  const release = await hold(page, "visits/files:mark");
  await viewer.getByRole("button", { name: "Save drawing" }).click();
  await line(0.6);
  await expect(lines).toHaveCount(1);
  release();
  await expect(viewer.getByRole("button", { name: "Hide drawing" })).toBeVisible();

  await viewer.getByRole("button", { name: "Change details" }).click();
  const details = page.getByRole("dialog", { name: "Change details" });
  await details.getByRole("radio", { name: "Front" }).click();
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(details.getByRole("radio", { name: "Front" })).toBeChecked();
  await details.getByRole("button", { name: "Save" }).click();
  await expect(details).toBeHidden();
  await expect(discard(page)).toHaveCount(0);
});

test("Take payment works again after staying with something not saved", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers/nicha"));
  await page.getByRole("button", { name: "Save map", exact: true }).click({ timeout: 60_000 });
  await expect(stepOf(page, /Body map/)).toContainText("Done");
  await page.getByRole("region", { name: "Body map" }).first().locator("[data-zone='back:sho-R']").click();
  await goToStep(page, /Checkout/);
  const pay = page.locator("[data-step-foot]:visible, [data-visit-dock]").getByRole("button", { name: /checkout|payment/i });
  await pay.click();
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(pay).toBeEnabled();
  await pay.click();
  await discard(page).getByRole("button", { name: "Discard" }).click();
  await expect(page).toHaveURL(/checkout/);
});

test("a company or an invoice half typed is asked about, and a made one is not", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers/tom?tab=money"));
  await page.getByRole("button", { name: "Add a company" }).click({ timeout: 60_000 });
  const company = page.getByRole("dialog", { name: "Company" });
  await company.getByLabel("Company name").fill("Invented Trading Co");
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(company.getByLabel("Company name")).toHaveValue("Invented Trading Co");
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Discard" }).click();
  await expect(company).toBeHidden();

  await page.evaluate(() => (window as unknown as { visitFixture: { fillSellerTaxId: () => Promise<unknown> } }).visitFixture.fillSellerTaxId());
  await page.getByRole("button", { name: "Pay later: make invoice" }).click();
  const invoice = page.getByRole("dialog", { name: "Make an invoice" });
  await invoice.getByLabel(/Address/).fill("1 Invented Road, Bangkok 10110");
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await invoice.getByRole("button", { name: "Make invoice" }).click();
  // Saved: the paper opens, and nothing is asked.
  await expect(page.getByRole("dialog", { name: /Invoice/ })).toContainText("Tom");
  await expect(discard(page)).toHaveCount(0);
});

test("an invite that is answered late leaves the person who is open by then", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers/settings?tab=permissions"));
  await page.getByRole("button", { name: "Invite" }).click({ timeout: 60_000 });
  const invite = page.getByRole("dialog", { name: "Invite to the Visit team" });
  await invite.getByLabel("Email").fill("lena@example.com");
  const release = await hold(page, "visits/access:invite");
  await invite.getByRole("button", { name: "Invite" }).click();
  await page.keyboard.press("Escape");
  await expect(invite).toBeHidden();
  await page.getByRole("columnheader").getByRole("button", { name: /Dr\. Krit/ }).click();
  const person = page.getByRole("dialog", { name: "Dr. Krit" });
  await expect(person).toBeVisible();
  release();
  await expect(page.getByRole("columnheader", { includeHidden: true }).filter({ hasText: /Lena/i })).toHaveCount(1);
  await expect(person).toBeVisible();
});

/** Every request naming `name` fails, as on a line that drops. */
async function fail(page: Page, name: string, times = Infinity) {
  let failed = 0;
  await page.route("**/*", async (route) => {
    if (!route.request().postData()?.includes(`"${name}"`) || failed++ >= times) return route.fallback();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await route.abort();
  });
}

test("after a save that failed the cursor is where it was", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers/nicha", "&shell=off"));
  await page.locator('button[data-quick][data-key="c"]').click({ timeout: 60_000 });
  const contact = page.getByRole("dialog", { name: "Contact" });
  await contact.getByRole("button", { name: "Edit phone or email" }).click();
  const email = contact.getByLabel("Email");
  await email.fill("a.b@example.com");
  await fail(page, "visits/day:updateContact");
  await email.press("Enter");
  await expect(contact.getByRole("alert")).toBeVisible();
  await expect(email).toBeFocused();
});

test("a new customer is made once, also after going back to the search or closing", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers?scope=today"));
  const button = page.getByRole("button", { name: /^Link customer to/ }).first(), dialog = page.getByRole("dialog", { name: "Link customer" });
  const made: string[] = [];
  page.on("request", (request) => { if (request.postData()?.includes('"visits/day:createCustomer"')) made.push(request.postData()!); });
  await fail(page, "visits/day:linkCustomer", 2);
  const add = async () => {
    await dialog.getByRole("button", { name: "New customer" }).click();
    await dialog.getByLabel("Name").fill("Zed Walker");
    await dialog.getByRole("button", { name: "Add customer" }).click();
  };
  await button.click({ timeout: 60_000 });
  await add();
  await expect(dialog.getByRole("alert")).toBeVisible();
  // What is typed is asked about, then dropped.
  await dialog.getByRole("button", { name: "Back to search" }).click();
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(dialog.getByLabel("Name")).toHaveValue("Zed Walker");
  await dialog.getByRole("button", { name: "Back to search" }).click();
  await discard(page).getByRole("button", { name: "Discard" }).click();
  await add();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toBeHidden();
  await button.click();
  await add();
  await expect(dialog).toBeHidden();
  expect(made).toHaveLength(1);
});

test("a half-typed new customer is asked about, and a made one opens without a question", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers?scope=today"));
  await page.getByRole("button", { name: "New customer" }).first().click({ timeout: 60_000 });
  const dialog = page.getByRole("dialog", { name: "New customer" });
  await dialog.getByLabel("Name").fill("Yara");
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(dialog.getByLabel("Name")).toHaveValue("Yara");
  // Somebody has the number already: picking them asks nothing either.
  await dialog.getByLabel("Phone").fill("+66 81 000 4821");
  await dialog.getByRole("button", { name: "Add customer" }).click();
  await dialog.getByRole("button", { name: /^Use Nicha/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Nicha/ })).toBeVisible();
  await expect(discard(page)).toBeHidden();
});

test("a goal that is saved late leaves the one that is open by then", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await somchaiAgreed(page);
  const numbers = page.getByRole("region", { name: "Numbers over time", exact: true });
  await numbers.getByRole("radio", { name: "Goals" }).click();
  const set = numbers.getByRole("button", { name: /goal$/ });
  await set.nth(0).click();
  const first = numbers.getByLabel(/^Goal for/);
  const name = await first.getAttribute("aria-label");
  await first.fill("120");
  const release = await hold(page, "visits/health:setGoal");
  await numbers.getByRole("button", { name: "Save goal" }).click();
  await set.nth(1).click();
  const second = numbers.getByLabel(/^Goal for/);
  await expect(second).not.toHaveAttribute("aria-label", name!);
  await second.fill("81");
  const saved = page.waitForResponse((response) => !!response.request().postData()?.includes('"visits/health:setGoal"'));
  release();
  await saved;
  await expect(numbers.getByText(/, goal/).first()).toBeVisible();
  await expect(second).toHaveValue("81");
});

test("a signature that isn't saved is asked about", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await page.goto(at("owner", "/admin/customers/somchai", "&shell=off"));
  await page.getByRole("region", { name: "Health records agreement" }).getByRole("button", { name: "Ask the customer" }).click({ timeout: 60_000 });
  const sheet = page.getByRole("dialog", { name: "Agreement to keep health records" });
  await sheet.getByRole("button", { name: "English" }).click();
  await sheet.getByRole("button", { name: "Sign here" }).click();
  const box = (await sheet.locator("canvas").boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 70, { steps: 6 });
  await page.mouse.up();
  await expect(sheet.getByRole("button", { name: "Save signature" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await discard(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(sheet.getByRole("button", { name: "Save signature" })).toBeEnabled();
  await sheet.getByRole("button", { name: "Save signature" }).click();
  await expect(sheet).toBeHidden();
  await expect(discard(page)).toBeHidden();
});

test("a results link that is being made keeps its panel open, for it is shown only once", async ({ page }) => {
  await page.setViewportSize(WIDE);
  await somchaiAgreed(page);
  await page.getByRole("button", { name: "Results link for the customer" }).click({ timeout: 30_000 });
  const panel = page.getByRole("dialog", { name: "Results link for the customer" });
  await panel.getByRole("combobox").click();
  await page.getByRole("option", { name: "English" }).click();
  const release = await hold(page, "visits/health:share");
  await panel.getByRole("button", { name: "Make link" }).click();
  await expect(page.locator("[data-locked]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.mouse.click(900, 700);
  release();
  await expect(panel.getByRole("textbox", { name: "Results link" })).toHaveValue(/\/results\//);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});
