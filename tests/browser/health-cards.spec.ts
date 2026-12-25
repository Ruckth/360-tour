import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * The health cards of the customer visit page and the customer's results page, on invented people and an invented
 * printout: nothing before the customer agreed, typing and reading numbers, the doctor's review and its rule, the
 * results link, withdrawal, and the switch off. Taps, at a phone, a tablet and a desk.
 */

const require = createRequire(import.meta.url);
const open = (query = "") => `/tests/browser/health-cards.html?${query}`;
type Fixture = { healthFixture: { cards(person: string): void; hold(): Promise<unknown>; results(token: string, locale: string): Promise<void> } };
const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const tap = (target: Locator) => target.tap();

/** The reader's own files, served from this checkout as the app's build serves them. */
async function serveReader(page: Page) {
  const files: Record<string, string> = {
    "worker.min.js": "tesseract.js/dist/worker.min.js",
    "tesseract-core-lstm.wasm.js": "tesseract.js-core/tesseract-core-lstm.wasm.js",
    "eng.traineddata.gz": "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
  };
  await page.context().route("**/guest-ocr-v1/*", (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop()!;
    return route.fulfill({ body: readFileSync(require.resolve(files[name])), contentType: name.endsWith(".js") ? "application/javascript" : "application/gzip" });
  });
}

/** An invented body scan printout, drawn in the page. */
async function printout(page: Page, degrees = 0) {
  const data = await page.evaluate((turn) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 900;
    const draw = canvas.getContext("2d")!;
    draw.fillStyle = "#fff";
    draw.fillRect(0, 0, 1200, 900);
    draw.translate(600, 450);
    draw.rotate(turn * Math.PI / 180);
    draw.translate(-600, -450);
    draw.fillStyle = "#000";
    draw.font = "40px Arial";
    ["BODY SCAN  (invented example)", "Weight                 81.4 kg", "Skeletal Muscle Mass   32.6 kg", "Percent Body Fat       24.8 %",
      "Visceral Fat Level     9", "Segmental Lean Analysis", "Right Arm              3.10 kg", "Left Arm               3.02 kg", "Trunk                  25.4 kg",
      "Target Weight          74.0 kg"].forEach((text, index) => {
      const [name, ...value] = text.split(/ {2,}/);
      draw.fillText(name, 80, 80 + index * 80);
      draw.fillText(value.join(" "), 700, 80 + index * 80);
    });
    return canvas.toDataURL("image/png").split(",")[1];
  }, degrees);
  return { name: "invented-printout.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") };
}

async function fits(page: Page, where: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${where} scrolls sideways`).toBeLessThanOrEqual(0);
}

async function touchSized(scope: Locator, where: string) {
  const small = await scope.locator("button:visible, input:visible:not([type=checkbox])").evaluateAll((items) => items
    .map((item) => ({ name: item.getAttribute("aria-label") || item.textContent || item.getAttribute("name"), height: Math.round(item.getBoundingClientRect().height) }))
    .filter((item) => item.height > 0 && item.height < 44));
  expect(small, `${where} has targets under 44px`).toEqual([]);
}

// The viewport is set with the context: resizing later drops the touch pointer.
for (const width of [390, 768, 1280]) test.describe(`at ${width}px`, () => {
  test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
  test(`consent, numbers, printout, review, link and withdrawal at ${width}px`, async ({ page }, info) => {
    test.setTimeout(180_000);
    await serveReader(page);
    const problems: string[] = [];
    const sent: { url: string; method: string; size: number; file: boolean }[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("request", (request) => sent.push({ url: request.url(), method: request.method(), size: request.postDataBuffer()?.length ?? 0,
      // The fixture carries its file route's bytes to the database in the tab's own worker.
      file: !!request.postData()?.includes('"customerFile"') }));
    await page.goto(open());
    const numbers = card(page, "Numbers over time"), plan = card(page, "Doctor’s plan");
    // A full-page shot resets Chromium's touch emulation, so only those after the size checks are full.
    const shot = (name: string, fullPage = false) => page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage });

    // Nothing before the customer agreed.
    const notice = page.getByRole("region", { name: "Health records agreement" });
    await expect(notice.getByText("Ask Somchai before keeping health records")).toBeVisible({ timeout: 60_000 });
    for (const name of ["Numbers over time", "Muscle by body part", "Blood test", "Doctor’s plan"]) await expect(card(page, name)).toHaveCount(0);
    await tap(notice.getByRole("button", { name: "Ask the customer" }));
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: "Customer agreed in person" })).toBeDisabled();
    await tap(sheet.getByRole("button", { name: "English" }));
    await expect(sheet.getByRole("button", { name: "Sign here" })).toHaveCount(0);
    await expect(sheet.getByText("I agree that my health records are kept and used for my care.")).toBeVisible();
    await fits(page, "the wording");
    await shot("1-consent");
    await tap(sheet.getByRole("button", { name: "Customer agreed in person" }));
    await expect(plan.getByText(/Agreed to keep health records \(said in person\)/)).toBeVisible();
    // 12 and 13: one place asks, and focus lands on the card's action.
    await expect(page.getByRole("status").filter({ hasText: "Agreement recorded" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Ask the customer" })).toHaveCount(0);
    // The words they were shown stay with the agreement.
    await tap(plan.getByText("What they were shown (English)"));
    await expect(plan.getByText("I agree that my health records are kept and used for my care.")).toBeVisible();
    await fits(page, "the words shown");
    await tap(plan.getByText("What they were shown (English)"));

    // Vital signs: a first set, then one that looks mistyped is asked about once.
    const vitals = async (upper: string, lower: string) => {
      await tap(numbers.getByRole("button", { name: "Add vital signs" }));
      const form = numbers.getByRole("form", { name: "Vital signs" });
      await expect(form.locator("[name=sys]")).toBeFocused();
      await form.locator("[name=sys]").fill(upper);
      await form.locator("[name=dia]").fill(lower);
      return form;
    };
    let form = await vitals("1310", "84");
    await tap(form.getByRole("button", { name: "Save vital signs" }));
    await expect(form.getByRole("alert")).toContainText("enter a number from");
    await form.locator("[name=sys]").fill("131");
    await form.locator("[name=temp]").fill("36,6");
    await tap(form.getByRole("button", { name: "Save vital signs" }));
    await expect(form.getByRole("alert")).toContainText("Use a dot for decimals");
    await form.locator("[name=temp]").fill("36.6");
    await expect(form.getByRole("group", { name: "Will be saved as" })).toContainText("Temperature: 36.6 °C");
    await form.getByLabel("Date measured").fill("2026-12-01");
    await touchSized(numbers, "the vital signs form");
    await tap(form.getByRole("button", { name: "Save vital signs" }));
    await expect(numbers.getByRole("button", { name: /Blood pressure, upper\s*131/ })).toBeVisible();
    await expect(numbers.getByRole("button", { name: "Add vital signs" })).toBeFocused();
    form = await vitals("181", "95");
    await expect(form.getByText(/Last 131/)).toBeVisible();
    await tap(form.getByRole("button", { name: "Save vital signs" }));
    await expect(form.getByRole("alert")).toContainText("Very different from last time");
    await fits(page, "the vital signs form");
    await shot("2-vitals");
    await tap(form.getByRole("button", { name: "Save vital signs" }));
    await expect(numbers.getByText("50 higher than 1 Dec 2026")).toBeVisible();

    // A blood test: thousands keep their size, range included, and are shown back before saving.
    const blood = card(page, "Blood test");
    await tap(blood.getByRole("button", { name: "Add blood test" }));
    const lab = blood.getByRole("form", { name: "Blood test" });
    await expect(lab.getByLabel("Test", { exact: true })).toBeFocused();
    await lab.getByLabel("Test", { exact: true }).fill("Platelets");
    await lab.getByLabel("Result").fill("250,000");
    await lab.getByLabel("Unit").fill("/uL");
    await lab.getByLabel("Lab range from").fill("150,000");
    await lab.getByLabel("Lab range to").fill("400,000");
    await expect(lab.getByRole("group", { name: "Will be saved as" })).toContainText("Platelets: 250000 /uL, lab range 150000–400000");
    await tap(lab.getByRole("button", { name: "Save blood test" }));
    await expect(blood.getByText("Lab range 150000–400000 /uL")).toBeVisible();

    // A printout: read here, shown beside each number, confirmed by staff. What wasn't read says so.
    await tap(numbers.getByRole("button", { name: "Add body scan" }));
    const scan = numbers.getByRole("form", { name: "Body scan" });
    await scan.getByLabel("Photo of the printout").setInputFiles(await printout(page, 2));
    await expect(scan.getByRole("alert")).toContainText("Take it again, straight from above", { timeout: 90_000 });
    await expect(scan.locator("[name=weight]")).toHaveValue("");
    await scan.getByLabel("Photo of the printout").setInputFiles(await printout(page));
    await expect(scan.getByText(/numbers read\. Check each one\./)).toBeVisible({ timeout: 90_000 });
    await expect(scan.locator("[name=weight]")).toHaveValue("81.4");
    await expect(scan.locator("[name=ll]")).toHaveValue("");
    await expect(scan.getByText("Not read from the photo: type it from the paper").first()).toBeVisible();
    // The date is the paper's, not today's, and staff say whose numbers these are.
    await expect(scan.getByLabel("Date measured")).toHaveValue("");
    await tap(scan.getByRole("button", { name: "Save body scan" }));
    await expect(scan.getByRole("alert")).toContainText("Enter the date on the printout");
    await scan.getByLabel("Date measured").fill("2026-12-22");
    await tap(scan.getByRole("button", { name: "Save body scan" }));
    await expect(scan.getByRole("alert")).toContainText("Check each number against the printout");
    await fits(page, "the printout");
    await shot("3-printout");
    await tap(scan.getByRole("checkbox", { name: /These are Somchai’s numbers from 22 Dec 2026/ }));
    await tap(scan.getByRole("button", { name: "Save body scan" }));
    await expect(card(page, "Muscle by body part").getByText("3.1 kg")).toBeVisible();

    // The doctor's review opens a warning.
    await tap(plan.getByRole("button", { name: "Write review" }));
    const review = plan.getByRole("form", { name: "Doctor review" });
    await review.getByRole("textbox", { name: /Summary for the customer/ }).fill("Invented summary for the example customer.");
    await tap(review.getByRole("button", { name: "Gentle only" }).or(review.getByRole("radio", { name: "Gentle only" })));
    await page.evaluate(() => (window as unknown as Fixture).healthFixture.hold());
    await expect(review.getByText("Someone changed the doctor’s rule or review since you opened this.")).toBeVisible();
    await tap(review.getByRole("button", { name: "Save review" }));
    await expect(review.getByText("Someone changed the doctor's rule. Look at it first.")).toBeVisible();
    await tap(review.getByRole("button", { name: "Use what is there now, keep my words" }));
    await expect(review.getByText(/Open now: “Ask the doctor before treatment” set by Dr\. Krit/)).toBeVisible();
    await tap(review.getByRole("button", { name: "Save review" }));
    await expect(plan.getByText("Invented summary for the example customer.")).toBeVisible();
    await expect(plan.getByRole("button", { name: "Write review" })).toBeFocused();
    // 9: what runs now is shown, whoever set it. 1: a softer review names what it lifts.
    await expect(plan.getByRole("group", { name: "Rules now" })).toContainText("Ask the doctor before treatment");
    await tap(plan.getByRole("button", { name: "Correct this review" }));
    await tap(review.getByRole("button", { name: "Any pressure" }).or(review.getByRole("radio", { name: "Any pressure" })));
    await expect(review.getByText(/Saving removes or shortens “Gentle pressure only” set by Dr\. Krit/)).toBeVisible();
    await expect(review.getByText(/Stays, set by hand: “Ask the doctor before treatment”/)).toBeVisible();
    await tap(review.getByRole("button", { name: "Cancel" }));
    await tap(page.getByRole("button", { name: "Warnings", exact: true }));
    await expect(page.getByRole("dialog").getByText("Gentle pressure only", { exact: true })).toBeVisible();
    await fits(page, "the warnings");
    await shot("4-warnings");
    await page.keyboard.press("Escape");

    // The customer's link, in Thai.
    await tap(plan.getByRole("button", { name: "Results link for the customer" }));
    const share = page.getByRole("dialog");
    await expect(share.getByRole("button", { name: "Make link" })).toBeDisabled();
    await expect(share.getByRole("checkbox", { name: /^Blood test, / })).toBeChecked();
    await tap(share.getByRole("combobox"));
    await tap(page.getByRole("option", { name: "English" }));
    await tap(share.getByRole("button", { name: "Make link" }));
    const address = await page.getByRole("textbox", { name: "Results link" }).inputValue();
    expect(new URL(address).search).toBe("");
    const token = address.split("/results/")[1];
    await shot("5-share");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await fits(page, "the cards");
    await touchSized(page.locator("main"), "the cards");
    await shot("6-cards", true);

    await page.evaluate((value) => (window as unknown as Fixture).healthFixture.results(value, "en"), token);
    const results = page.getByTestId("guest-results");
    await expect(results.getByText("Invented summary for the example customer.")).toBeVisible();
    await expect(results.getByText(/50 higher than/)).toBeVisible();
    await expect(results).not.toContainText("Somchai");
    await fits(page, "the results page");
    await shot("7-results", true);

    // Withdrawal: at once nothing shows, and the link is dead.
    await page.evaluate(() => (window as unknown as Fixture).healthFixture.cards("doctor"));
    await tap(plan.getByRole("button", { name: "Withdraw agreement" }));
    await tap(page.getByRole("alertdialog").getByRole("button", { name: "Withdraw agreement" }));
    await expect(page.getByText("Somchai withdrew their agreement to keep health records")).toBeVisible();
    await expect(numbers.getByRole("button", { name: /Blood pressure/ })).toHaveCount(0);
    await expect(plan.getByText("Invented summary for the example customer.")).toHaveCount(0);
    await shot("8-withdrawn", true);
    await page.evaluate((value) => (window as unknown as Fixture).healthFixture.results(value, "th"), token);
    await expect(results).toHaveAttribute("data-state", "unavailable");

    // The picture was read here: nothing went to another site. It is kept once, through the site's own private file route.
    expect(await page.evaluate(() => (window as unknown as { __fileRequests: string[] }).__fileRequests.filter((line) => line.startsWith("POST ")))).toEqual(["POST /api/customer-file/upload"]);
    const origin = new URL(page.url()).origin;
    expect(sent.filter((request) => !request.url.startsWith(origin) && !/^(blob|data):/.test(request.url))).toEqual([]);
    expect(sent.filter((request) => request.method !== "GET" && request.size > 8_000 && !request.file)).toEqual([]);
    expect(sent.filter((request) => request.file)).toHaveLength(1);
    expect(problems).toEqual([]);
  });
});

test("with health records off there is no health card and nothing to add", async ({ page }) => {
  await page.goto(open("switches=on"));
  await expect(page.getByRole("button", { name: "Warnings", exact: true })).toBeVisible({ timeout: 60_000 });
  for (const name of ["Numbers over time", "Muscle by body part", "Blood test"]) await expect(card(page, name)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Ask the customer|Add vital signs|Add body scan|Add blood test|Write review/ })).toHaveCount(0);
});

test("someone who may not see health results gets none", async ({ page }) => {
  await page.goto(open("as=therapist"));
  await expect(page.getByRole("button", { name: "Warnings", exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("region")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Add vital signs|Write review/ })).toHaveCount(0);
});
