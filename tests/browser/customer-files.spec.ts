import { expect, test, type Page } from "@playwright/test";

/*
 * Photos and files on the customer visit fixture, with taps. Every picture here is drawn by the test: shapes,
 * never a person. Requests for files run the app's own HTTP actions on the fixture database.
 */
const SIZES = [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
type Fixture = { visitFixture: { as(person: string, href: string): void; customers: Record<string, string> } };

async function openFiles(page: Page, person = "owner", more = "") {
  await page.goto(`/tests/browser/customer-visit.html?path=/admin/today&switches=all${more}`);
  await page.waitForSelector("[data-fixture-ready]");
  return page.evaluate((who) => {
    const fixture = (window as unknown as Fixture).visitFixture;
    const id = fixture.customers.somchai;
    fixture.as(who, `/admin/customers/${id}?tab=files`);
    return id;
  }, person);
}

/** An invented picture: a shape on a colour. */
async function picture(page: Page, hue: number, name: string) {
  const data = await page.evaluate((colour) => {
    const canvas = document.createElement("canvas");
    canvas.width = 480; canvas.height = 640;
    const context = canvas.getContext("2d")!;
    context.fillStyle = `hsl(${colour} 40% 70%)`; context.fillRect(0, 0, 480, 640);
    context.fillStyle = `hsl(${colour} 40% 35%)`; context.beginPath(); context.arc(240, 320, 140, 0, 7); context.fill();
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
  }, hue);
  return { name, mimeType: "image/jpeg", buffer: Buffer.from(data, "base64") };
}

const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const tiles = (page: Page) => page.getByRole("button", { name: /photo/i }).filter({ has: page.locator("img") });

async function addFromLibrary(page: Page, angle: string, files: Awaited<ReturnType<typeof picture>>[]) {
  await page.getByRole("button", { name: "Take photos" }).tap();
  const camera = page.getByRole("dialog", { name: "Take photos" });
  await camera.getByRole("radio", { name: angle }).tap();
  await camera.locator("input[type=file]").setInputFiles(files);
  await camera.getByRole("button", { name: files.length === 1 ? "Save photo" : `Save ${files.length} photos` }).tap();
}

/** A tall picture, so a drawing placed by the wrong proportions would show. */
async function tall(page: Page, name: string) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 300; canvas.height = 900;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#9bc"; context.fillRect(0, 0, 300, 900);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  return { name, mimeType: "image/jpeg", buffer: Buffer.from(data, "base64") };
}

async function drawLine(page: Page, viewer: ReturnType<Page["getByRole"]>) {
  await viewer.getByRole("button", { name: "Draw on this photo" }).tap();
  const box = (await viewer.getByRole("application", { name: "Draw here" }).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6, { steps: 8 });
  await page.mouse.up();
}

test.use({ hasTouch: true });

for (const size of SIZES) {
  test.describe(`at ${size.width}px`, () => {
    test.use({ viewport: size });

    test("photos from the library, without a camera: several at once, look, draw, delete and undo", async ({ page }) => {
      await openFiles(page);
      await expect(page.getByText("No files yet")).toBeVisible();
      await page.getByRole("button", { name: "Take photos" }).tap();
      await expect(page.getByText("The camera can’t be used here. Choose photos instead.")).toBeVisible();
      const camera = page.getByRole("dialog", { name: "Take photos" });
      await camera.locator("input[type=file]").setInputFiles([await picture(page, 20, "one.jpg"), await picture(page, 200, "two.jpg")]);
      await expect(camera.getByRole("list", { name: "Photos to save" }).getByRole("listitem")).toHaveCount(2);
      await camera.getByRole("button", { name: "Retake back photo" }).first().tap();
      await camera.locator("input[type=file]").setInputFiles([await picture(page, 120, "three.jpg")]);
      await camera.getByRole("button", { name: "Save 2 photos" }).tap();
      await expect(tiles(page)).toHaveCount(2);
      await expect(tiles(page).first().locator("img")).toHaveAttribute("src", /^blob:/);
      expect(await noSideways(page)).toBe(true);

      await tiles(page).first().tap();
      const viewer = page.getByRole("dialog");
      await expect(viewer.getByRole("img", { name: /Back photo/ })).toBeVisible();
      await expect(viewer.getByText(/by /)).toBeVisible();
      // The name is not cut short by the buttons beside it.
      expect(await viewer.getByText("1 of 2", { exact: true }).evaluate(mark => mark.parentElement!.scrollWidth <= mark.parentElement!.clientWidth)).toBe(true);
      await viewer.getByRole("button", { name: "Next file" }).tap();
      await viewer.getByRole("button", { name: "Zoom in" }).tap();
      await viewer.getByRole("button", { name: "Zoom out" }).tap();
      await viewer.getByRole("button", { name: "Draw on this photo" }).tap();
      const pad = viewer.getByRole("application", { name: "Draw here" });
      const box = (await pad.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6, { steps: 8 });
      await page.mouse.up();
      await viewer.getByRole("button", { name: "Save drawing" }).tap();
      // The drawing is a copy, and the photo as taken is still there.
      await expect(viewer.getByRole("button", { name: "Hide drawing" })).toBeVisible();
      await expect(viewer.getByRole("button", { name: "Remove drawing" })).toBeVisible();
      for (const button of await viewer.getByRole("button").all()) {
        const area = await button.boundingBox();
        if (area) expect(area.height).toBeGreaterThanOrEqual(36);
      }
      expect(await noSideways(page)).toBe(true);

      await viewer.getByRole("button", { name: "Delete this file" }).tap();
      await expect(tiles(page)).toHaveCount(2);
      // Focus goes to the file that took its place, not to the page.
      await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-file"))).toBe(true);
      await page.getByRole("button", { name: "Undo" }).tap();
      await expect(tiles(page)).toHaveCount(3);

      await page.getByRole("button", { name: "Select" }).tap();
      await page.getByRole("checkbox").nth(0).tap();
      await page.getByRole("checkbox").nth(1).tap();
      await page.getByRole("button", { name: "Compare" }).tap();
      await expect(page.getByRole("dialog", { name: "Compare" }).getByRole("img")).toHaveCount(2);
      expect(await noSideways(page)).toBe(true);
    });

    test("a paper: what it is, the list view, the bin", async ({ page }) => {
      await openFiles(page);
      await page.getByTestId("file-picker").setInputFiles({ name: "Invented waiver.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") });
      const add = page.getByRole("dialog", { name: "Add file" });
      await add.getByRole("radio", { name: "Signed paper" }).tap();
      await add.getByRole("button", { name: "Save" }).tap();
      await page.getByRole("radio", { name: "List" }).tap();
      await expect(page.getByText("Invented waiver")).toBeVisible();
      await page.getByRole("searchbox", { name: "Search files" }).fill("nothing like this");
      await expect(page.getByText("No file matches.")).toBeVisible();
      await page.getByRole("button", { name: "Clear filters" }).tap();
      await page.getByRole("button", { name: /Paper/ }).tap();
      await expect(page.getByRole("dialog").getByRole("link", { name: "Open the PDF" })).toBeVisible();
      await page.getByRole("dialog").getByRole("button", { name: "Delete this file" }).tap();
      // The empty list takes Select away, which moves Bin on a phone.
      await expect(page.getByText("No files yet")).toBeVisible();
      await page.getByRole("button", { name: "Bin" }).tap();
      await expect(page.getByRole("button", { name: "Put back" })).toBeVisible();
      await page.getByRole("button", { name: "Put back" }).tap();
      await expect(page.getByText("The bin is empty.")).toBeVisible();
      expect(await noSideways(page)).toBe(true);
    });
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: SIZES[0] });

  test("a lost connection keeps the photo until it is sent", async ({ page }) => {
    await openFiles(page);
    await page.evaluate(() => { (window as unknown as { __filesOffline: boolean }).__filesOffline = true; });
    await addFromLibrary(page, "Front", [await picture(page, 40, "one.jpg")]);
    await expect(page.getByText("1 not sent yet. Kept on this page until sent.")).toBeVisible();
    await page.evaluate(() => { (window as unknown as { __filesOffline: boolean }).__filesOffline = false; });
    await page.getByRole("button", { name: "Send all again" }).tap();
    await expect(tiles(page)).toHaveCount(1);
    await expect(page.getByText(/not sent yet/)).toHaveCount(0);
  });

  test("the files card adds to the visit, and someone without the switch gets nothing", async ({ page }) => {
    const id = await openFiles(page);
    await addFromLibrary(page, "Back", [await picture(page, 90, "one.jpg")]);
    await expect(tiles(page)).toHaveCount(1);
    const asked = await page.evaluate(() => (window as unknown as { __fileRequests: string[] }).__fileRequests.find((line) => line.startsWith("GET"))!);
    // The address a browser asks for holds the file's row id and nothing that opens it by itself.
    expect(asked).toMatch(/^GET \/api\/customer-file\/[^/?]+\?size=thumb$/);
    // Someone who may only read care notes is shown no file, and the same address gives them nothing.
    await page.evaluate(([customer]) => (window as unknown as Fixture).visitFixture.as("cashier", `/admin/files-card?customer=${customer}&visit=a_none`), [id]);
    await expect(page.locator("[data-signed-in=cashier]")).toBeAttached();
    expect(await page.evaluate(async (line) => (await fetch(line.slice(4))).status, asked)).toBe(404);
    await page.evaluate(([customer]) => (window as unknown as Fixture).visitFixture.as("owner", `/admin/files-card?customer=${customer}&visit=a_none`), [id]);
    await expect(page.getByRole("heading", { name: "Photos and files" })).toBeVisible();
    await expect(page.getByRole("link", { name: "All files" })).toBeVisible();
    expect(await noSideways(page)).toBe(true);
  });
});


test.describe("what the first audit found", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a drawing sits where it was drawn, small too, and is not lost to a key", async ({ page }) => {
    await openFiles(page);
    await addFromLibrary(page, "Back", [await tall(page, "tall.jpg"), await picture(page, 200, "two.jpg")]);
    await expect(tiles(page)).toHaveCount(2);
    await tiles(page).last().tap();
    const viewer = page.getByRole("dialog", { name: /Back photo/ });
    await expect(viewer.getByRole("img", { name: /Back photo/ })).toBeVisible();
    await drawLine(page, viewer);
    const where = await viewer.getByText(/ by /).textContent();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await expect(viewer.getByRole("button", { name: "Save drawing" })).toBeEnabled();
    expect(await viewer.getByText(/ by /).textContent()).toBe(where);
    await page.keyboard.press("Escape");
    const ask = page.getByRole("alertdialog");
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Keep editing" }).tap();
    await viewer.getByRole("button", { name: "Save drawing" }).tap();
    await expect(viewer.getByRole("button", { name: "Hide drawing" })).toBeVisible();
    await viewer.getByRole("button", { name: "About this file" }).tap();
    await expect(viewer.getByText("People with “See photos”")).toBeVisible();
    await expect(viewer.getByText("Opened by")).toBeVisible();
    for (const button of await viewer.getByRole("button").all()) {
      const area = await button.boundingBox();
      if (area) expect(Math.min(area.width, area.height), (await button.getAttribute("aria-label")) ?? "").toBeGreaterThanOrEqual(36);
    }
    await viewer.getByRole("button", { name: "Compare with another photo" }).tap();
    await expect(page.getByRole("dialog", { name: "Compare" }).getByRole("img")).toHaveCount(2);
    await page.getByRole("dialog", { name: "Compare" }).getByRole("button", { name: "Close" }).tap();
    await viewer.getByRole("button", { name: "Close" }).tap();
    // The thumbnail of the tall copy draws in the picture's own shape.
    await expect(page.locator("[data-file] svg")).toHaveAttribute("viewBox", /^0 0 333\.3/);
    await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-file"))).toBe(true);

    // Closing "Change details" comes back to the file too, and a wrong customer can be searched from here.
    await tiles(page).first().tap();
    await viewer.getByRole("button", { name: "Change details" }).tap();
    const details = page.getByRole("dialog", { name: "Change details" });
    await expect(details.getByLabel("Wrong customer? Move it to")).toBeVisible();
    await details.getByRole("button", { name: "Close" }).tap();
    await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-file"))).toBe(true);
  });

  test("a deleted photo doesn't come back while the list is on its way", async ({ page }) => {
    test.setTimeout(90_000);
    // Each answer takes a second, so what is on screen before it can be seen.
    const id = await openFiles(page, "owner", "&net=1000");
    await addFromLibrary(page, "Front", [await picture(page, 40, "one.jpg"), await picture(page, 200, "two.jpg")]);
    const files = page.locator("button[data-file]");
    await expect(files).toHaveCount(2, { timeout: 30_000 });
    // Opened again: opening the tab now answers with both.
    const go = (href: string) => page.evaluate((to) => (window as unknown as Fixture).visitFixture.as("owner", to), href);
    await go("/admin/today");
    await expect(files).toHaveCount(0);
    await go(`/admin/customers/${id}?tab=files`);
    await expect(files).toHaveCount(2, { timeout: 30_000 });
    await page.waitForTimeout(1500);
    const gone = (await files.first().getAttribute("data-file"))!;
    await page.getByRole("button", { name: "Select" }).tap();
    await files.first().tap();
    await page.getByRole("button", { name: "Delete", exact: true }).tap();
    await expect(files).toHaveCount(1, { timeout: 30_000 });
    await page.getByRole("button", { name: "Bin" }).tap();
    await expect(page.locator(`[data-file="${gone}"]`)).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Back to files" }).tap();
    await expect(page.getByRole("button", { name: "Bin" })).toBeVisible();
    for (let look = 0; look < 15; look++) {
      expect(await page.locator(`[data-file="${gone}"]`).count()).toBe(0);
      await page.waitForTimeout(100);
    }
    await expect(files).toHaveCount(1);
  });

  test("nothing is left out without a word, and a type is asked for", async ({ page }) => {
    await openFiles(page);
    const many = [];
    for (let index = 0; index < 14; index += 1) many.push(await picture(page, index * 20, `many-${index}.jpg`));
    await page.getByRole("button", { name: "Take photos" }).tap();
    const camera = page.getByRole("dialog", { name: "Take photos" });
    await camera.locator("input[type=file]").setInputFiles(many);
    await expect(camera.getByText(/many-12\.jpg, many-13\.jpg/)).toBeVisible();
    await camera.getByRole("button", { name: "Save 12 photos" }).tap();
    await expect(camera.getByRole("list", { name: "Photos to save" }).getByRole("listitem")).toHaveCount(2);
    await camera.getByRole("button", { name: "Save 2 photos" }).tap();
    await expect(camera).toBeHidden();

    await page.getByTestId("file-picker").setInputFiles([
      { name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a picture") },
      await picture(page, 90, "paper.jpg"),
    ]);
    const add = page.getByRole("dialog", { name: "Add 2 files" });
    await expect(add.getByRole("button", { name: "Save" })).toBeDisabled();
    await add.getByLabel("Type of file 1").getByText("Signed paper").tap();
    await add.getByLabel("Type of file 2").getByText("Photo").tap();
    await add.getByLabel("Type of file 2").getByText("Signed paper").tap();
    await add.getByRole("button", { name: "Save" }).tap();
    const rest = page.getByRole("dialog", { name: "Add file" });
    await expect(rest.getByText(/could not be read/)).toBeVisible();
    await rest.getByRole("button", { name: "Take out file 1" }).tap();
    await expect(rest).toBeHidden();
  });

  test("leaving with shots not saved asks first", async ({ page }) => {
    await openFiles(page);
    await page.getByRole("button", { name: "Take photos" }).tap();
    const camera = page.getByRole("dialog", { name: "Take photos" });
    await camera.locator("input[type=file]").setInputFiles([await picture(page, 30, "one.jpg")]);
    await expect(camera.getByRole("list", { name: "Photos to save" })).toBeVisible();
    const asks = () => page.evaluate(() => { const leaving = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(leaving); return leaving.defaultPrevented; });
    await expect.poll(asks).toBe(true);
    await camera.getByRole("button", { name: "Discard" }).tap();
    await expect.poll(asks).toBe(false);
  });
});
