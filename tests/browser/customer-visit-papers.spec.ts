import { expect, test, type Page } from "@playwright/test";

/*
 * Where filled-in forms and health records meet the private files: a signature drawn with a finger, and a
 * lab paper attached to a blood test. The bytes go through the app's own file HTTP actions on the fixture
 * database. Every paper here is made by the test.
 */
type Stored = { files: string[]; uploaded: number; signed: string[]; steps: string[] };
type Fixture = { visitFixture: { as(person: string, href: string): void; customers: Record<string, string>; stored(): Promise<Stored> } };

const open = (path: string, more = "&switches=all") => `/tests/browser/customer-visit.html?path=${encodeURIComponent(path)}${more}`;
const stored = (page: Page) => page.evaluate(() => (window as unknown as Fixture).visitFixture.stored());

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test("a blood test consent signed with a finger is stored once and ticks its step", async ({ page }) => {
  await page.goto(open("/admin/visit-form?who=Somchai&form=bloodc", "&switches=all&as=frontdesk"));
  const pad = page.getByRole("img", { name: "Sign here" }).or(page.locator("canvas"));
  await expect(pad).toBeVisible({ timeout: 20_000 });
  const before = await stored(page);
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 90, { steps: 8 });
  await page.mouse.up();
  // The connection drops: the form stays as it was filled in and nothing is stored.
  await page.evaluate(() => Object.assign(window, { __filesOffline: true }));
  await page.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(page.getByText("Not sent. Check the connection.")).toBeVisible();
  expect(await stored(page)).toEqual(before);
  await page.evaluate(() => Object.assign(window, { __filesOffline: false }));
  await page.getByRole("button", { name: "Save", exact: true }).dblclick();
  await expect(page.getByTestId("saved")).toBeVisible();
  const after = await stored(page);
  expect(after.files).toEqual([...before.files, "signature"]);
  // The picture and its thumbnail.
  expect(after.uploaded).toBe(before.uploaded + 2);
  expect(after.signed).toEqual(["bloodc"]);
  expect(after.steps.sort()).toEqual([...before.steps, "blood"].sort());
});

test("a lab PDF is saved with its blood test and opened from Files, stored once", async ({ page }) => {
  await page.goto(open("/admin/today"));
  await page.waitForSelector("[data-fixture-ready]");
  const customer = await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).visitFixture;
    fixture.as("owner", `/admin/lab-card?customer=${fixture.customers.somchai}`);
    return fixture.customers.somchai;
  });
  await page.getByRole("button", { name: "Ask the customer" }).tap();
  const ask = page.getByRole("dialog", { name: "Agreement to keep health records" });
  await ask.getByRole("button", { name: "English" }).tap();
  // Signed here, with a finger: the consent's signature goes to the files too.
  await ask.getByRole("button", { name: "Sign here" }).tap();
  const pad = ask.locator("canvas");
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 80, { steps: 8 });
  await page.mouse.up();
  await ask.getByRole("button", { name: "Save signature" }).tap();
  await expect(ask).toBeHidden();

  await page.getByRole("button", { name: "Add blood test" }).tap();
  const form = page.getByRole("form", { name: "Blood test" });
  await form.getByLabel("Test", { exact: true }).fill("Invented marker");
  await form.getByLabel("Result").fill("5");
  await form.getByLabel("Lab paper (optional)").setInputFiles({ name: "paper.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n") });
  await form.getByRole("button", { name: "Save blood test" }).tap();
  await expect(form).toBeHidden();
  await expect(page.getByText("Invented marker")).toBeVisible();
  expect((await stored(page)).files.sort()).toEqual(["lab", "signature"]);

  await page.evaluate((id) => (window as unknown as Fixture).visitFixture.as("owner", `/admin/customers/${id}?tab=files`), customer);
  await page.getByRole("button", { name: /Blood test/ }).filter({ hasText: "Blood test" }).first().tap();
  await expect(page.getByRole("dialog")).toContainText("Blood test");
  expect((await stored(page)).files.filter((kind) => kind === "lab")).toHaveLength(1);
});
