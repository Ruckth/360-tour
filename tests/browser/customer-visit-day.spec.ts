import { expect, test, type Page } from "@playwright/test";
import { goToStep, step, steps } from "./customer-visit/steps";

/* A whole visit from the page, on the app's real functions and invented people (customer-visit.html). */
const open = (query: string) => `/tests/browser/customer-visit.html?switches=on&${query}`;

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

for (const width of [390, 1280]) {
  test(`a whole massage visit at ${width} px`, async ({ page }, info) => {
    test.setTimeout(150_000);
    const errors = watch(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(open("as=owner&path=/admin/customers/anna"));
    await expect(page.getByRole("heading", { name: "Anna Keller", level: 1 })).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: info.outputPath("1-open.png"), fullPage: true });

    await page.getByRole("button", { name: "Mark arrived" }).click();
    await expect(step(page, /Arrived/)).toContainText("Done");

    await page.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(step(page, /Body map/)).toContainText("Skipped");
    // Undo brings it back, and it can be skipped again.
    await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
    await expect(step(page, /Body map/)).toContainText("Now");
    await page.getByRole("button", { name: "Skip", exact: true }).click();

    await expect(page.getByRole("group", { name: "Missing forms" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("2-stop.png"), fullPage: true });
    const scent = page.getByRole("group", { name: "Before the service" });
    if (await scent.isVisible()) {
      await scent.getByRole("button").first().click();
    }
    await page.getByRole("button", { name: "Start anyway" }).click();
    await expect(step(page, /Massage/)).toContainText("In progress");
    await page.screenshot({ path: info.outputPath("3-running.png"), fullPage: true });

    await page.getByRole("button", { name: "Finish massage" }).click();
    await expect(step(page, /Massage/)).toContainText("Done");
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(page.getByRole("button", { name: "Open checkout" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("4-pay.png"), fullPage: true });
    await fits(page);
    expect(errors).toEqual([]);
  });
}

test("a form handed to the customer stays locked until the staff code", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  // Real reloads need the fixture's shell: the lock sits in front of it.
  await page.goto(open("as=owner&path=/admin/customers/anna"));
  await expect(page.getByRole("heading", { name: "Anna Keller", level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Form", exact: true }).click();
  await page.getByRole("button", { name: "Massage consent" }).click();
  await page.getByRole("button", { name: "Hand to customer" }).click();
  await page.getByRole("textbox", { name: "4-digit code" }).or(page.getByLabel("4-digit code")).first().fill("4821");
  await page.getByRole("button", { name: "Lock and hand over" }).click();
  const staff = page.getByRole("button", { name: "Staff", exact: true });
  await expect(staff).toBeVisible();
  await expect(page.getByRole("heading", { name: "Anna Keller" })).toHaveCount(0);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  // The code is never kept as typed.
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("4821");

  // From here on the page loads anew, and the fixture makes a new database each time: the locked form's
  // visit is then not there, which only the fixture does.
  expect(errors).toEqual([]);
  for (const address of [open("as=owner&path=/admin/customers/anna"), open("as=owner&path=/admin/checkout")]) {
    await page.goto(address);
    await expect(staff).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("navigation")).toHaveCount(0);
  }
  await page.goBack();
  await expect(staff).toBeVisible({ timeout: 60_000 });
  await fits(page);

  await staff.click();
  const back = page.getByRole("dialog", { name: "Back to staff" });
  await back.getByLabel("4-digit code").fill("1111");
  await back.getByRole("button", { name: "Unlock" }).click();
  await expect(back.getByRole("alert")).toHaveText("That’s not the code.");
  await back.getByLabel("4-digit code").fill("4821");
  await back.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await expect(staff).toHaveCount(0);
});

/** Answers every yes/no "No" and every choice with the first, and writes a few words in every box. */
async function fillForm(page: Page, panel: ReturnType<Page["locator"]>) {
  await expect(panel.locator("[data-question], canvas").first()).toBeVisible();
  for (const question of await panel.locator("[data-question]").all()) {
    const choices = question.getByRole("radio").or(question.locator("button[aria-pressed]"));
    if (await choices.count()) await (await question.getByText("No", { exact: true }).count() ? question.getByText("No", { exact: true }) : choices.first()).click();
    else await question.locator("input, textarea").first().fill("7");
  }
  const pad = panel.locator("canvas");
  if (await pad.count()) {
    await pad.scrollIntoViewIfNeeded();
    const box = (await pad.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 50);
    await page.mouse.down();
    await page.mouse.move(box.x + 180, box.y + 90, { steps: 8 });
    await page.mouse.up();
  }
}

for (const width of [390, 1280]) {
  test(`a whole health check visit at ${width} px`, async ({ page }, info) => {
    test.setTimeout(200_000);
    const errors = watch(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/tests/browser/customer-visit.html?switches=health&as=owner&path=/admin/customers/somchai");
    await expect(page.getByRole("heading", { name: "Somchai Wattana", level: 1 })).toBeVisible({ timeout: 60_000 });
    const at = (label: string) => step(page, new RegExp(label));
    const panel = (label: string) => page.locator(`section[aria-label='${label}']:visible`).first();
    // A step's buttons are at the foot of its card, or in a phone's dock.
    const buttons = page.locator("[data-step-foot]:visible, [data-visit-dock]");

    // What is typed stays while another step is looked at.
    await goToStep(page, new RegExp("Questions"));
    const box = panel("Questions").locator("input[type=text], textarea, input:not([type])").first();
    const typed = await box.count() ? box : null;
    if (typed) await typed.fill("Kept words");
    await goToStep(page, new RegExp("Vital signs"));
    await goToStep(page, new RegExp("Questions"));
    if (typed) await expect(typed).toHaveValue("Kept words");
    await fillForm(page, panel("Questions"));
    await buttons.getByRole("button", { name: "Save", exact: true }).click();
    await expect(at("Questions")).toContainText("Done");

    // The customer agrees to keep health records, asked once, in place.
    await expect(panel("Vital signs")).toBeVisible();
    await panel("Vital signs").getByRole("button", { name: "Ask the customer" }).click();
    const ask = page.getByRole("dialog", { name: "Agreement to keep health records" });
    await ask.getByRole("button", { name: "English" }).click();
    await ask.getByRole("button", { name: "Customer agreed in person" }).click();
    for (const [label, save] of [["Vital signs", "Save vital signs"], ["Body scan", "Save body scan"]] as const) {
      const form = panel(label).locator("form");
      // Blood pressure needs both of its numbers.
      const numbers = form.locator("input[inputmode=decimal], input[inputmode=numeric]");
      await numbers.first().fill(label === "Vital signs" ? "128" : "72");
      if (label === "Vital signs") await numbers.nth(1).fill("82");
      // The main button is on screen without scrolling to it.
      await form.locator("input[inputmode=decimal], input[inputmode=numeric]").first().scrollIntoViewIfNeeded();
      await expect(form.getByRole("button", { name: save })).toBeInViewport();
      await form.getByRole("button", { name: save }).click();
      await expect(at(label)).toContainText("Done");
    }

    await fillForm(page, panel("Blood test"));
    await buttons.getByRole("button", { name: "Save", exact: true }).click();
    await expect(at("Blood test")).toContainText("Done");

    const review = panel("Doctor").locator("form");
    await review.locator("textarea").first().fill("Walk every day.");
    await review.getByLabel("Massage", { exact: true }).locator("button").first().click();
    await review.getByRole("button", { name: "Save review" }).click();
    await expect(at("Doctor")).toContainText("Done");
    await expect(page.getByRole("button", { name: "Open checkout" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("health-done.png") });
    // A filled-in form opens from the list with one tap, so two from arriving on the page.
    await page.getByRole("region", { name: "Past forms" }).getByRole("button").first().click();
    await expect(page.getByRole("dialog").getByText(/^(Signed|Filled in) by /)).toBeVisible();
    await fits(page);
    expect(errors).toEqual([]);
  });
}

test("the keyboard opens the quick actions and presses the step's main button", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watch(page);
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(open("as=owner&path=/admin/customers/anna"));
  await expect(page.getByRole("heading", { name: "Anna Keller", level: 1 })).toBeVisible({ timeout: 60_000 });
  // A letter only goes to the button; Enter does it.
  await page.keyboard.press("f");
  await expect(page.getByRole("button", { name: "Form", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Fill in a form" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator("body").click({ position: { x: 700, y: 800 } });
  await page.keyboard.press("d");
  await expect(page.getByRole("button", { name: "Mark arrived" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(step(page, /Arrived/)).toContainText("Done");
  // The button pressed is gone: the keyboard is on the next step.
  await expect(page.getByRole("heading", { name: "Body map", level: 2 })).toBeFocused();
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.getByTestId("toast").getByRole("button", { name: "Undo" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(step(page, /Body map/)).toContainText("Now");
  expect(errors).toEqual([]);
});

test("the therapist is told when nothing is left, without a next customer until the list can name one", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(open("as=therapist&shell=off&path=/admin/customers/nicha"));
  await expect(page.getByRole("heading", { name: "Nicha Sutham", level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  const before = page.getByRole("group", { name: "Before the service" });
  await expect(page.getByRole("group", { name: "Missing forms" })).toBeVisible();
  if (await before.isVisible()) {
    await before.getByRole("button").first().click();
  }
  await page.getByRole("button", { name: "Start anyway" }).click();
  await page.getByRole("button", { name: "Finish massage" }).click();
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.getByRole("region", { name: "Done for you" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Next:/ })).toHaveCount(0);
  expect(errors.filter((error) => !error.includes("500"))).toEqual([]);
});

test("seeing the page as someone shows their tabs, steps and cards, and nothing to press on them", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watch(page);
  await page.goto(open("as=therapist&shell=off&path=/admin/see-as?who=nicha"));
  await expect(page.getByRole("heading", { name: "Nicha Sutham" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("list", { name: "Their tabs" })).not.toContainText("Money");
  await expect(page.getByRole("list", { name: "Their cards" })).toContainText("Photos and forms");
  await step(page, /Checkout|Massage/).first().getByRole("button").click();
  // Only the steps can be picked.
  expect(await page.locator("button:visible").count()).toBe(await steps(page).getByRole("button").count());
  expect(errors).toEqual([]);
});

test("Past forms lists the booking questions, one tap from the answer", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(open("as=owner&path=/admin/customers/anna"));
  const past = page.getByRole("region", { name: "Past forms" });
  await past.getByRole("button", { name: /20 Nov · booking questions/ }).click({ timeout: 60_000 });
  await expect(page.getByRole("dialog").getByText("Lemongrass")).toBeInViewport();
  await fits(page);
  expect(errors).toEqual([]);
});
