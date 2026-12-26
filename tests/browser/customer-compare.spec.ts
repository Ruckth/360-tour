import { expect, test, type Page } from "@playwright/test";

/*
 * Compare on the customer visit fixture: photos, numbers, muscle, blood test, form answers, body maps and
 * visits. Invented people, results typed through the app's own mutations, and pictures drawn here.
 */
type Fixture = {
  visitFixture: {
    customers: Record<string, string>;
    run(person: string, name: string, args: Record<string, unknown>): Promise<void>;
    answer(name: string, value: unknown): void;
    mayOnly(permissions: string[]): Promise<void>;
  };
  __blobs: Set<string>;
};
const SIZES = [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
const ADDRESS = "/tests/browser/customer-visit.html?switches=health&as=nurse&shell=off&path=/admin/customers/somchai";

/** Counts the pictures held in the page's memory. */
async function countBlobs(page: Page) {
  await page.addInitScript(() => {
    const held = new Set<string>();
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (value: Blob) => { const url = create(value); held.add(url); return url; };
    URL.revokeObjectURL = (url: string) => { held.delete(url); revoke(url); };
    Object.assign(window, { __blobs: held });
  });
}
const held = (page: Page) => page.evaluate(() => (window as unknown as Fixture).__blobs.size);
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await countBlobs(page);
  await page.goto(ADDRESS);
  await expect(page.getByRole("heading", { name: "Somchai Wattana", level: 1 })).toBeVisible({ timeout: 30_000 });
  return errors;
}

/** Consent, three days of vital signs and scans, two blood tests, through the app's own functions. */
async function results(page: Page) {
  await page.evaluate(async () => {
    const fixture = (window as unknown as Fixture).visitFixture;
    const customerId = fixture.customers.somchai;
    await fixture.run("nurse", "visits/health:consent", { customerId, state: "agreed", wordingVersion: "2026-12-draft-1", language: "en", how: "said_in_person", seen: null, operationKey: "consent" });
    const value = (key: string, amount: number, unit: string, range: { low?: number; high?: number } = {}) => ({ key, label: key, value: amount, unit, ...range });
    const save = (kind: string, date: string, values: unknown[], source: string) =>
      fixture.run("nurse", "visits/health:saveResult", { customerId, kind, date, values, source, operationKey: `${kind}-${date}` });
    const vitals = (date: string, sys: number, dia: number) => save("vitals", date, [value("sys", sys, "mmHg"), value("dia", dia, "mmHg")], "typed");
    await vitals("2026-06-10", 138, 88);
    await vitals("2026-09-14", 134, 86);
    await vitals("2026-12-02", 131, 84);
    const scan = (date: string, arm: number, weight: number) => save("scan", date, [
      value("weight", weight, "kg"), value("ra", arm, "kg"), value("la", 3.1, "kg"), value("tr", 25, "kg"), value("rl", 9, "kg"), value("ll", 8.9, "kg"),
    ], "printout");
    await scan("2026-09-14", 3.1, 82);
    await scan("2026-12-02", 3.3, 80.9);
    const lab = (date: string, glucose: number) => save("lab", date, [
      { key: "", label: "Fasting glucose", value: glucose, unit: "mg/dL", low: 70, high: 99 }, { key: "", label: "Platelets", value: 250000, unit: "/uL" },
    ], "lab_report");
    await lab("2026-09-14", 112);
    await lab("2026-12-02", 94);
  });
}

/** Three invented back photos on three days, from the library as a phone hands them over. */
async function photos(page: Page, days: string[], shape: { width: number; height: number } = { width: 480, height: 640 }) {
  await page.getByRole("region", { name: "Photos and files" }).getByRole("button", { name: "Take photos" }).click();
  const camera = page.getByRole("dialog", { name: "Take photos" });
  await expect(camera.getByText("The camera can’t be used here. Choose photos instead.")).toBeVisible();
  await camera.locator("input[type=file]").evaluate(async (input: HTMLInputElement, { dates, shape }) => {
    const transfer = new DataTransfer();
    for (const [index, date] of dates.entries()) {
      const canvas = document.createElement("canvas");
      canvas.width = shape.width; canvas.height = shape.height;
      const context = canvas.getContext("2d")!;
      context.fillStyle = `hsl(${index * 90} 40% 70%)`; context.fillRect(0, 0, shape.width, shape.height);
      context.fillStyle = `hsl(${index * 90} 40% 35%)`; context.fillRect(140, 180 + index * 4, 200, 380);
      const blob = await new Promise<Blob>((done) => canvas.toBlob((value) => done(value!), "image/jpeg"));
      transfer.items.add(new File([blob], `${index}.jpg`, { type: "image/jpeg", lastModified: Date.parse(`${date}T10:00:00+07:00`) }));
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { dates: days, shape });
  await camera.getByRole("button", { name: days.length === 1 ? "Save photo" : `Save ${days.length} photos` }).click();
  await expect(camera).toBeHidden();
  // One test server saves for every test at once, so on a busy machine this takes longer than a page normally waits.
  await expect(page.getByRole("region", { name: "Not saved yet" })).toHaveCount(0, { timeout: 30_000 });
}

const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const compare = (page: Page) => page.getByRole("dialog", { name: "Compare" });
const pick = (scope: ReturnType<typeof compare>, group: string, name: string) => scope.getByRole("radiogroup", { name: group }).getByRole("radio", { name, exact: true }).click();

for (const size of SIZES) {
  test.describe(`at ${size.width}px`, () => {
    test.use({ viewport: size, hasTouch: true });

    test("photos: one says so, two compare in four ways, lines give words, and nothing stays in memory", async ({ page }, info) => {
      test.setTimeout(150_000);
      const errors = await open(page);
      await photos(page, ["2026-09-14"]);
      const photosCard = card(page, "Compare photos");
      await expect(photosCard.getByText("Only one back photo so far, from 14 Sep. Take another to compare.")).toBeVisible();
      await photosCard.getByRole("button", { name: "Take a back photo" }).click();
      const camera = page.getByRole("dialog", { name: "Take photos" });
      await expect(camera.getByRole("radio", { name: "Back" })).toBeChecked();
      await camera.getByRole("button", { name: "Close" }).click();

      await photos(page, ["2026-12-02", "2026-12-20"]);
      await expect(photosCard.getByRole("img", { name: /Back photo/ })).toHaveCount(2);
      // The newest two, the older on the left.
      await expect(photosCard.getByRole("img", { name: /Back photo/ }).first()).toHaveAttribute("alt", "Back photo, 2 Dec");
      await photosCard.getByRole("button", { name: "Full screen: photos" }).click();
      await expect(page).toHaveURL(/compare/);
      const panel = compare(page);
      await expect(panel.getByRole("img", { name: /Back photo/ })).toHaveCount(2);
      await expect(panel.getByTestId("compare-name")).toHaveText("Somchai Wattana");
      expect(await noSideways(page)).toBe(true);
      // Both pictures zoom together, by the buttons and by a double tap.
      const shownAt = () => panel.getByRole("img", { name: /Back photo/ }).evaluateAll((list) => list.map((item) => item.closest<HTMLElement>("[style*=scale]")!.style.transform));
      await panel.getByRole("button", { name: "Zoom in" }).click();
      expect(await shownAt()).toEqual(["translate(0%, 0%) scale(1.5)", "translate(0%, 0%) scale(1.5)"]);
      await panel.getByRole("button", { name: "Zoom out" }).click();
      const picture = panel.getByRole("img", { name: /Back photo/ }).first();
      await picture.tap();
      await picture.tap();
      await expect.poll(async () => (await shownAt()).map((value) => value.includes("scale(2.5)"))).toEqual([true, true]);
      await picture.tap();
      await picture.tap();
      await expect.poll(async () => (await shownAt()).map((value) => value.includes("scale(1)"))).toEqual([true, true]);

      await pick(panel, "View of photos", "Slider");
      const slider = panel.getByRole("slider", { name: /Slide between/ });
      await slider.focus();
      await page.keyboard.press("ArrowRight");
      await expect(slider).toHaveValue("51");
      await pick(panel, "View of photos", "Overlay");
      await panel.getByRole("button", { name: /Switch between/ }).click();
      await expect(panel.getByText(/Showing 20 Dec/)).toBeVisible();
      await pick(panel, "View of photos", "All dates");
      await expect(panel.getByRole("button", { name: /Compare the back photo from/ })).toHaveCount(3);
      await panel.getByRole("button", { name: "Compare the back photo from 14 Sep" }).click();
      await expect(panel.getByRole("img", { name: /Back photo/ }).first()).toHaveAttribute("alt", "Back photo, 14 Sep");

      await panel.getByRole("button", { name: "Grid" }).click();
      await panel.getByRole("button", { name: "Measure" }).click();
      // Two taps on the first photo, the keyboard's way on the second.
      const layer = panel.getByTestId("measure-layer").first();
      const box = (await layer.boundingBox())!;
      await layer.tap({ position: { x: box.width * 0.2, y: box.height * 0.3 } });
      await layer.tap({ position: { x: box.width * 0.8, y: box.height * 0.27 } });
      await expect(panel.getByText(/Shoulders: [\d.]+° from level, higher on the right of the picture/)).toBeVisible();
      await panel.getByRole("button", { name: "Add a shoulder line, 20 Dec" }).click();
      await expect(panel.getByText("Shoulders: Level in the picture")).toBeVisible();
      await expect(panel.getByText(/Shoulders: [\d.]+° less tilt than before/)).toBeVisible();
      await panel.getByRole("button", { name: /Move the first end of the shoulder line, 20 Dec/ }).focus();
      await page.keyboard.press("ArrowDown");
      await expect(panel.getByText("Shoulders: Level in the picture")).toHaveCount(0);
      expect(await noSideways(page)).toBe(true);
      await page.screenshot({ path: info.outputPath(`photos-${size.width}.png`) });

      // Back closes it, and only the card's own pictures stay.
      await page.goBack();
      await expect(panel).toBeHidden();
      await expect(page).not.toHaveURL(/compare/);
      // The card shows the view last used, and no line or place was kept.
      expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("visit-view")).map(([, value]) => value))).toEqual(["two"]);
      const cardPictures = await photosCard.locator("img[src^=blob]").count() + await card(page, "Photos and files").locator("img[src^=blob]").count();
      await expect.poll(() => held(page)).toBe(cardPictures);
      expect(errors).toEqual([]);
    });

    test("numbers, muscle and blood test: every view, on the card and over the whole screen", async ({ page }, info) => {
      test.setTimeout(150_000);
      const errors = await open(page);
      await results(page);

      const numbers = card(page, "Numbers over time");
      await numbers.getByRole("button", { name: /Blood pressure, upper/ }).click();
      await expect(numbers.getByRole("img", { name: /Upper: .*131 mmHg\. Lower: .*84 mmHg/ })).toBeVisible();
      // Weight was measured by the scans only, on two dates.
      await expect(numbers.getByText(/Solid line: upper/)).toBeVisible();
      await numbers.getByRole("button", { name: "Full screen: numbers" }).click();
      const panel = compare(page);
      // No goal is set and Compare only reads, so there is no Goals view.
      await expect(panel.getByRole("radio", { name: "Goals" })).toHaveCount(0);
      for (const view of ["All", "Table", "Trend"]) {
        await pick(panel, "View of numbers", view);
        expect(await noSideways(page)).toBe(true);
      }
      await pick(panel, "View of numbers", "Table");
      await expect(panel.getByRole("table", { name: "Numbers by date" }).getByRole("columnheader", { name: /10 Jun 2026/ })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`numbers-${size.width}.png`) });

      await pick(panel, "What to compare", "Muscle");
      await pick(panel, "View of muscle", "Left, right");
      await expect(panel.getByText("0.2 kg more on the right")).toBeVisible();
      await pick(panel, "View of muscle", "Table");
      await expect(panel.getByRole("table", { name: /Muscle by body part/ })).toBeVisible();
      await pick(panel, "View of muscle", "Body");
      expect(await noSideways(page)).toBe(true);

      await pick(panel, "What to compare", "Blood test");
      await pick(panel, "View of blood test", "Range");
      await expect(panel.getByText("Within the lab range.")).toBeVisible();
      await expect(panel.getByText(/No range on the report/)).toBeVisible();
      await page.screenshot({ path: info.outputPath(`lab-${size.width}.png`) });
      await pick(panel, "View of blood test", "Over time");
      await expect(panel.getByRole("img", { name: /Fasting glucose: / })).toBeVisible();
      await pick(panel, "View of blood test", "Table");
      await expect(panel.getByRole("table", { name: "Blood test results by date" })).toBeVisible();
      expect(await noSideways(page)).toBe(true);

      // The agreement is withdrawn while it is open: nothing of it is left.
      await page.evaluate(() => {
        const fixture = (window as unknown as Fixture).visitFixture;
        return fixture.run("nurse", "visits/health:consent", { customerId: fixture.customers.somchai, state: "withdrawn", wordingVersion: "2026-12-draft-1", language: "en", how: "said_in_person", operationKey: "withdrawn" });
      });
      await expect(panel.getByRole("table")).toHaveCount(0);
      await expect(panel.getByText(/glucose/)).toHaveCount(0);
      await panel.getByRole("button", { name: "Close" }).click();
      await expect(panel).toBeHidden();
      expect(errors).toEqual([]);
    });
  });
}

test.describe("answers, body maps and visits", () => {
  test.use({ viewport: SIZES[0], hasTouch: true });

  test("what changed between two sets of answers, and visits once they can be read", async ({ page }, info) => {
    test.setTimeout(150_000);
    const errors = await open(page);
    await page.evaluate(async () => {
      const fixture = (window as unknown as Fixture & { visitFixture: { stored(): Promise<unknown> } }).visitFixture;
      const answer = (id: string, at: string, answers: Record<string, unknown>) => ({
        id, formKey: "massageq", formName: "Before massage", version: 1, date: at, at: 1, by: "Ploy", complete: true, language: "en",
        questions: [{ key: "pressure", label: "Pressure you like", type: "choice", sensitivity: "plain" }, { key: "scent", label: "Scent", type: "choice", sensitivity: "plain" }],
        answers, hidden: [], outcome: null, signed: false, replaces: null,
      });
      fixture.answer("visits/answers:compare", { answers: [answer("b", "2026-12-02", { pressure: "Gentle", scent: "Lemongrass" }), answer("a", "2026-11-14", { pressure: "Firm", scent: "Lemongrass" })], more: false });
    });
    // The name shows before the visit under it has loaded, and only the loaded visit hears the key.
    await expect(card(page, "Photos and files")).toBeVisible();
    await page.keyboard.press("c");
    const panel = compare(page);
    await expect(panel).toBeVisible();
    await pick(panel, "What to compare", "Answers");
    await expect(panel.getByText("1 answer changed.")).toBeVisible();
    await expect(panel.getByRole("row", { name: /Pressure you like Firm Gentle/ })).toBeVisible();
    await expect(panel.getByRole("row", { name: /Scent/ })).toHaveCount(0);
    await panel.getByRole("radiogroup", { name: "View of answers" }).getByRole("radio", { name: "All answers" }).click();
    await expect(panel.getByRole("row", { name: /Scent Lemongrass Lemongrass/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath("answers-390.png") });

    await page.evaluate(() => {
      const spot = (zone: string, mark: string) => ({ side: "back", zone, mark });
      const visit = (date: string, spots: unknown[]) => ({
        visitId: null, key: `a_${date}`, date, activityKey: "massage", what: "Massage", withName: "Mali",
        map: { spots, mapped: true, pressure: null, scent: null, note: null }, note: { text: "Slept well", quick: ["Neck tight"], by: "Mali", at: 1 },
      });
      (window as unknown as Fixture).visitFixture.answer("visits/care:history", {
        visits: [visit("2026-12-02", [spot("sho-L", "focus"), spot("knee-R", "avoid")]), visit("2026-11-14", [spot("sho-L", "focus"), spot("low", "focus")])], more: false,
      });
    });
    await pick(panel, "What to compare", "Body map");
    const changes = panel.getByRole("region", { name: "Changes" });
    await expect(changes.getByText("Focus no longer marked: Lower back")).toBeVisible();
    await expect(changes.getByText("Avoid added: Right back of knee")).toBeVisible();
    expect(await noSideways(page)).toBe(true);
    await page.screenshot({ path: info.outputPath("body-390.png"), animations: "disabled" });
    await pick(panel, "View of body maps", "Most often");
    await expect(panel.getByRole("region", { name: "Marked most often" }).getByText("2 of 2 visits")).toBeVisible();
    await pick(panel, "What to compare", "Visits");
    await expect(panel.getByText("Neck tight. Slept well").first()).toBeVisible();
    await panel.getByRole("radio", { name: "Year" }).click();
    await expect(panel.getByRole("table", { name: "Days with a visit, by month" })).toBeVisible();
    expect(await noSideways(page)).toBe(true);
    // A link to one card opens it, and Close leaves the page without it.
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page).not.toHaveURL(/compare/);
    expect(errors).toEqual([]);
  });

  test("a link with ?compare= opens it, and a lost right empties it", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = await open(page);
    await photos(page, ["2026-09-14", "2026-12-02"]);
    await page.evaluate(() => (window as unknown as { fixtureRouter: { push(href: string): void } }).fixtureRouter.push(`/admin/customers/${(window as unknown as Fixture).visitFixture.customers.somchai}?compare=cmp`));
    const panel = compare(page);
    await expect(panel.getByRole("img", { name: /Back photo/ })).toHaveCount(2);
    await page.evaluate(() => (window as unknown as Fixture).visitFixture.mayOnly(["care", "forms"]));
    await expect(panel.getByRole("img")).toHaveCount(0);
    await expect(panel.getByText("You can’t see this. Ask a manager if you need it.")).toBeVisible();
    await expect.poll(async () => await held(page) - await card(page, "Photos and files").locator("img[src^=blob]").count()).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
});

test.describe("shapes, small results and choosing the days", () => {
  test.use({ viewport: SIZES[1], hasTouch: true });

  test("an upright and a sideways photo are only put side by side; a chosen photo is the one shown", async ({ page }, info) => {
    test.setTimeout(150_000);
    const errors = await open(page);
    await photos(page, ["2026-09-14"], { width: 640, height: 480 });
    await photos(page, ["2026-12-02", "2026-12-20"]);
    await card(page, "Photos and files").getByRole("button", { name: /Back photo.*14 Sep/ }).click();
    await page.getByRole("button", { name: "Compare with another photo" }).click();
    const panel = compare(page);
    await expect(panel.getByRole("img", { name: "Back photo, 14 Sep" })).toBeVisible();
    await expect(panel.getByRole("img", { name: "Back photo, 20 Dec" })).toBeVisible();
    await expect(panel.getByText("One photo is upright and the other sideways, so they are shown side by side.")).toBeVisible();
    await expect(panel.getByRole("radio", { name: "Slider" })).toBeDisabled();
    await expect(panel.getByRole("radio", { name: "Overlay" })).toBeDisabled();
    await expect(panel.getByTestId("compare-name")).toHaveText("Somchai Wattana");
    await page.screenshot({ path: info.outputPath("shapes-768.png"), animations: "disabled" });
    expect(errors).toEqual([]);
  });

  test("small results keep their digits, two days can be chosen, and one day draws no line", async ({ page }, info) => {
    test.setTimeout(150_000);
    const errors = await open(page);
    await results(page);
    await page.evaluate(async () => {
      const fixture = (window as unknown as Fixture).visitFixture;
      const customerId = fixture.customers.somchai;
      const lab = (date: string, value: number, operationKey: string) => fixture.run("nurse", "visits/health:saveResult", {
        customerId, kind: "lab", date, source: "lab_report", operationKey, values: [{ key: "", label: "Trace marker", value, unit: "ug/L", high: 0.005 }],
      });
      await lab("2026-12-10", 0.001, "trace-1");
      await lab("2026-12-20", 0.0049, "trace-2");
    });
    const blood = card(page, "Blood test");
    await expect(blood.getByText(/^0\.0049 ug\/L$/)).toBeVisible();
    await expect(blood.getByText(/0\.0039 higher than 10 Dec/)).toBeVisible();
    await blood.getByRole("button", { name: "Full screen: blood test" }).click();
    const panel = compare(page);
    await pick(panel, "View of blood test", "Table");
    // Every test ever measured, not only those of the latest report.
    await expect(panel.getByRole("rowheader", { name: /Platelets/ })).toBeVisible();
    await expect(panel.getByRole("row", { name: /94 2 Dec 2026 70–99/ })).toBeVisible();
    await pick(panel, "View of blood test", "Range");
    await panel.getByRole("combobox", { name: "Older date" }).click();
    await page.getByRole("option", { name: "14 Sep 2026" }).click();
    await expect(panel.getByText(/Not measured on 14 Sep 2026/)).toBeVisible();
    await page.screenshot({ path: info.outputPath("trace-768.png"), animations: "disabled" });
    expect(errors).toEqual([]);
  });
});

test.describe("keyboard only, and dark", () => {
  test.use({ viewport: SIZES[2] });

  test("C opens, the arrow keys change the view and the type, Escape closes", async ({ page }, info) => {
    test.setTimeout(120_000);
    const errors = await open(page);
    await results(page);
    await expect(card(page, "Numbers over time").getByRole("button", { name: "Full screen: numbers" })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("c");
    const panel = compare(page);
    // It opens on the first thing this person may compare; Numbers is one key away.
    await panel.getByRole("radiogroup", { name: "What to compare" }).getByRole("radio", { name: "Numbers" }).press("Space");
    await expect(panel.getByRole("radiogroup", { name: "View of numbers" })).toBeVisible();
    // Tab to the view toggle, move to "All" with the arrows and choose it.
    const trend = panel.getByRole("radio", { name: "Trend" });
    for (let i = 0; i < 10 && !(await trend.evaluate((node) => node === document.activeElement)); i++) await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowRight");
    await expect(panel.getByRole("radio", { name: "All" })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(panel.getByRole("radio", { name: "All" })).toBeChecked();
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.screenshot({ path: info.outputPath("numbers-dark.png"), animations: "disabled" });
    await panel.getByRole("radiogroup", { name: "What to compare" }).getByRole("radio", { name: "Blood test" }).press("Space");
    await expect(panel.getByText("Within the lab range.")).toBeVisible();
    await page.screenshot({ path: info.outputPath("lab-dark.png"), animations: "disabled" });
    await panel.getByRole("radiogroup", { name: "What to compare" }).getByRole("radio", { name: "Muscle" }).press("Space");
    await expect(panel.getByText(/Scan of/)).toBeVisible();
    await page.screenshot({ path: info.outputPath("scan-dark.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    // C does nothing while typing.
    await card(page, "Numbers over time").getByRole("button", { name: "Add vital signs" }).press("Enter");
    await page.getByRole("form", { name: "Vital signs" }).locator("[name=sys]").press("c");
    await expect(compare(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
