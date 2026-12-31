import { expect, test, type Page, type Route } from "@playwright/test";
import { step, steps } from "./customer-visit/steps";
import { PRESET_FORMS } from "../../convex/shared/visitActivities";

/* What happens between a tap and a start: unfinished answers, a new Yes, a refused or unanswered start, a changed form. */
type Fixture = {
  as: (person: string, href?: string) => void;
  customers: Record<string, string>;
  addReturning: (id: string) => Promise<unknown>;
  stored: () => Promise<{ answers: { formKey: string; complete: boolean }[] }>;
  visitsToday: () => Promise<{ visit: string; name: string; service: string; customerId: string }[]>;
  write: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};
const URL = "/tests/browser/customer-visit.html?switches=on&as=owner&path=/admin/today";
const question = (page: Page, key: string) => page.locator(`[data-question='${key}']:visible`);
const answer = (page: Page, key: string, words: "Yes" | "No") => question(page, key).getByText(words, { exact: true }).click();
const stored = (page: Page) => page.evaluate(async () => (await (window as unknown as { visitFixture: Fixture }).visitFixture.stored()).answers);

/** The owner on today's massage of one guest. */
async function guest(page: Page, who: string, { returning = false, width = 390 } = {}) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(URL);
  await expect(page.locator("[data-fixture-ready]")).toBeAttached({ timeout: 60_000 });
  await page.evaluate(async ([name, again]) => {
    const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture;
    if (again) await fixture.addReturning(fixture.customers[name as string]);
    fixture.as("owner", `/admin/customers/${fixture.customers[name as string]}`);
  }, [who, returning] as const);
  await expect(steps(page)).toBeVisible({ timeout: 30_000 });
}
/** A new version of a built-in form, saved in Settings while the page is open. */
async function changeForm(page: Page, key: string, relabel: string) {
  const preset = PRESET_FORMS.find((form) => form.key === key)!;
  const { name, kind, again, need, staffOnly, mustAnswer, activityKeys, order } = preset;
  const questions = preset.questions.map((item) => item.key === relabel ? { ...item, label: `${item.label} Since last time?` } : item);
  await page.evaluate(async (args) => { await (window as unknown as { visitFixture: Fixture }).visitFixture.write("visits/forms:save", args); },
    { key, expectedRevision: 0, form: { name, kind, again, need, staffOnly, mustAnswer, activityKeys: [...activityKeys], order }, questions });
}
/** The fixture's writes go over HTTP: this stands between the tap and the server. */
const onStart = (page: Page, handle: (route: Route, body: { args: [string, string, Record<string, unknown>] }) => Promise<void>) =>
  page.route("**/*", async (route) => {
    const text = route.request().postData();
    if (!text?.includes("visits/visit:start")) return route.fallback();
    await handle(route, JSON.parse(text));
  });

test("\"Start anyway\" keeps a Yes, shows its warning and starts on a second tap", async ({ page }) => {
  await guest(page, "anna");
  await page.getByRole("button", { name: "Mark arrived" }).click();
  await page.getByRole("button", { name: "Save map", exact: true }).click();
  await answer(page, "care", "Yes");
  // A Yes that needs words asks for them first.
  await page.getByRole("button", { name: "Start anyway" }).click();
  await expect(question(page, "care").getByRole("alert")).toBeVisible();
  // The cursor is in the question that is short of an answer, for whoever types or listens.
  await expect(question(page, "care").locator(":focus")).toHaveCount(1);
  expect(await stored(page)).toEqual([]);
  await question(page, "care").getByRole("textbox").fill("Pregnant, 5 months");
  await page.getByRole("button", { name: "Start anyway" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Needs care" }).first()).toBeVisible();
  await expect(step(page, /Massage/)).not.toContainText("In progress");
  expect(await stored(page)).toEqual([{ formKey: "massageq", complete: false }]);
  await page.getByRole("button", { name: "Start with this warning" }).click();
  await expect(step(page, /Massage/)).toContainText("In progress");
});

test("while a start is on its way its answers stay as they were sent, and can be changed again when it failed", async ({ page }) => {
  await guest(page, "anna");
  await page.getByRole("button", { name: "Mark arrived" }).click();
  await page.getByRole("button", { name: "Save map", exact: true }).click();
  await answer(page, "care", "No");
  let fail!: () => void;
  const gate = new Promise<void>((resolve) => { fail = resolve; });
  await onStart(page, async (route) => { await gate; await route.abort(); });
  const locked = page.locator("[data-locked]").filter({ has: page.locator("[data-question='care']") });
  await page.getByRole("button", { name: "Start anyway" }).click();
  await expect(locked).toHaveCount(1);
  await question(page, "care").getByText("Yes", { exact: true }).click({ force: true });
  await expect(question(page, "care").getByRole("textbox")).toHaveCount(0);
  fail();
  await expect(locked).toHaveCount(0);
  await answer(page, "care", "Yes");
  await expect(question(page, "care").getByRole("textbox")).toBeVisible();
});

test("on the body map step too, and the form's pressure and scent are asked once", async ({ page }) => {
  await guest(page, "nicha", { returning: true, width: 1280 });
  await expect(question(page, "pressure")).toBeVisible();
  await expect(page.getByRole("group", { name: "Pressure", exact: true })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Scent", exact: true })).toHaveCount(0);
  await answer(page, "new", "Yes");
  await question(page, "new").getByRole("textbox").fill("Left knee");
  await page.getByRole("button", { name: "Start massage" }).click();
  await page.getByRole("button", { name: "Start anyway" }).click();
  // The answers and the map are saved; the start waits for the warning to be read.
  await expect(step(page, /Body map/)).toContainText("Done");
  await expect(page.getByRole("status").filter({ hasText: "Needs care" }).first()).toBeVisible();
  await expect(step(page, /Massage/)).not.toContainText("In progress");
  await page.getByRole("button", { name: "Start with this warning" }).click();
  await expect(step(page, /Massage/)).toContainText("In progress");
});

test("pressure is asked once, and \"Discuss on arrival\" answers the form and the booking", async ({ page }) => {
  await guest(page, "nicha", { returning: true });
  await expect(question(page, "pressure")).toBeVisible();
  // The booking's own "Pressure preference" is the same question.
  await expect(page.getByRole("group", { name: /Pressure preference/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Same as last time" }).click();
  await question(page, "pressure").getByRole("radio", { name: "Discuss on arrival" }).click();
  await page.getByRole("button", { name: "Start massage" }).click();
  await expect(step(page, /Massage/)).toContainText("In progress");
  const kept = await page.evaluate(async () => (await (window as unknown as { visitFixture: { stored: () => Promise<{ chosen: { form: string[]; booking: string[] } }> } }).visitFixture.stored()).chosen);
  expect(kept.form.at(-1)).toBe("Discuss on arrival");
  expect(kept.booking).toContain("Discuss on arrival");
});

for (const [what, words, handle] of [
  ["the calendar changed", "didn’t start", async (route: Route, body: { args: [string, string, Record<string, unknown>] }) => {
    body.args[2].expectedAppointmentRevision = 99;
    await route.fallback({ postData: JSON.stringify(body) });
  }],
  ["the reply was lost", "No reply came for the start", async (route: Route) => { await route.abort(); }],
] as const) {
  test(`a start that fails after saving says what was saved, when ${what}`, async ({ page }) => {
    await guest(page, "nicha", { returning: true });
    await page.getByRole("button", { name: "Same as last time" }).click();
    await onStart(page, handle);
    await page.getByRole("button", { name: "Start massage" }).click();
    const note = page.getByRole("alert").filter({ hasText: "The answers and body map were saved." });
    await expect(note).toContainText(words);
    await expect(step(page, /Body map/)).toContainText("Done");
  });
}

// A visit keeps the version it was first saved with, so the change lands before the first save.
test("a changed form loads the new questions and keeps the answers of the others", async ({ page }) => {
  await guest(page, "nicha", { returning: true });
  await answer(page, "new", "No");
  await answer(page, "care", "No");
  await changeForm(page, "massageq", "care");
  await page.getByRole("button", { name: "Load the new questions" }).click();
  await expect(question(page, "care")).toContainText("Since last time?");
  await expect(question(page, "new").getByRole("radio", { name: "No" })).toBeChecked();
  await expect(question(page, "care").getByRole("radio", { name: "No" })).not.toBeChecked();
});

test("\"Same as last time\" leaves a safety question with new words open", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(URL);
  await expect(page.locator("[data-fixture-ready]")).toBeAttached({ timeout: 60_000 });
  await page.evaluate(async () => {
    const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture;
    await fixture.addReturning(fixture.customers.nicha);
  });
  await changeForm(page, "massageq", "care");
  await page.evaluate(() => { const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture; fixture.as("owner", `/admin/customers/${fixture.customers.nicha}`); });
  await page.getByRole("button", { name: "Same as last time" }).click();
  await expect(question(page, "care")).toContainText("New wording");
  await expect(question(page, "care").getByRole("radio", { name: "No" })).not.toBeChecked();
  await expect(question(page, "new").getByRole("radio", { name: "No" })).toBeChecked();
});

test("a handed-over form that couldn't be saved is named once the device is back", async ({ page }) => {
  await guest(page, "anna");
  await page.getByRole("button", { name: "Mark arrived" }).click();
  await page.getByRole("button", { name: "Save map", exact: true }).click();
  await page.getByRole("button", { name: "Answer now" }).click();
  await page.getByRole("button", { name: "Hand to customer" }).click();
  await page.getByRole("textbox", { name: "4-digit code" }).or(page.getByLabel("4-digit code")).first().fill("1234");
  await page.getByRole("button", { name: "Lock and hand over" }).click();
  const locked = page.locator("[data-hand-over]");
  const pad = locked.locator("canvas");
  await expect(pad).toBeVisible();
  // The server refuses the save, as for a form changed or a visit taken over meanwhile.
  await page.route("**/*", async (route) => {
    const text = route.request().postData();
    if (!text?.includes("visits/answers:save")) return route.fallback();
    const body = JSON.parse(text) as { args: [string, string, Record<string, unknown>] };
    body.args[2].version = 99;
    await route.fallback({ postData: JSON.stringify(body) });
  });
  await pad.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 80, { steps: 8 });
  await page.mouse.up();
  await locked.getByRole("button", { name: "Save", exact: true }).click();
  await expect(locked.getByRole("status").filter({ hasText: /./ }).last()).toBeVisible();
  await locked.getByRole("button", { name: "Staff" }).click();
  await page.getByLabel("4-digit code").fill("1234");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "couldn’t be saved" })).toBeVisible();
});

test("a health check still in service offers Finish after its last step", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(URL);
  await expect(page.locator("[data-fixture-ready]")).toBeAttached({ timeout: 60_000 });
  // Seeded as running: today's health check.
  await page.evaluate(async () => {
    const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture;
    const visit = (await fixture.visitsToday()).find((item) => item.service === "Full health check")!;
    fixture.as("owner", `/admin/customers/${visit.customerId}?visit=${visit.visit}`);
  });
  await expect(steps(page)).toBeVisible({ timeout: 30_000 });
  const finish = page.getByRole("button", { name: "Finish health check" });
  const skip = page.getByRole("button", { name: "Skip", exact: true });
  await expect(skip).toBeVisible();
  await expect(finish).toHaveCount(0);
  for (let left = 8; left && await skip.count(); left--) {
    const current = await steps(page).innerText();
    await skip.click();
    await expect.poll(() => steps(page).innerText()).not.toBe(current);
  }
  await finish.click();
  await expect(finish).toHaveCount(0);
  await expect(page.getByText("Finished", { exact: true }).or(page.getByText("Completed", { exact: true })).first()).toBeVisible();
});

test("the side panel asks before it drops body map marks", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(URL.replace("/admin/today", "/admin/customers/settings?tab=activities"));
  await page.getByRole("group", { name: "Activities" }).getByRole("button", { name: /^Massage/ }).click();
  await page.getByRole("switch", { name: "Fill in the step on the page" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Massage saved")).toBeVisible();
  await page.evaluate(() => { const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture; fixture.as("owner", `/admin/customers/${fixture.customers.nicha}`); });
  await page.getByRole("button", { name: "Open body map" }).click();
  const panel = page.getByRole("dialog", { name: "Body map" });
  await panel.locator("[data-zone='back:sho-R']:visible").first().click();
  await page.keyboard.press("Escape");
  const ask = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Discard" }).click();
  await expect(panel).toHaveCount(0);
});

test("customer settings: Layout and Not shown are folded with a count, and a folded change is marked (27)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(URL.replace("/admin/today", "/admin/customers/settings?tab=activities"));
  await page.getByRole("group", { name: "Activities" }).getByRole("button", { name: /^Massage/ }).click();
  const layout = page.getByRole("group", { name: "Layout" });
  const summary = layout.locator("summary").first();
  await expect(summary).toContainText(/Layout · \d+ cards? shown/);
  await expect(layout.getByRole("switch", { name: "Hide empty cards" })).toBeHidden();
  await summary.click();
  const notShown = layout.locator("summary", { hasText: "Not shown" });
  await expect(notShown).toContainText(/\d+ cards?/);
  const shown = layout.getByRole("switch", { name: /^Show / }).locator("visible=true");
  const name = (await shown.first().getAttribute("aria-label"))!;
  await shown.first().click();
  // It moves into Not shown, which opens so it stays in view.
  await expect(layout.getByRole("switch", { name, exact: true })).toBeVisible();
  await expect(notShown).toContainText("Not saved");
  await summary.click();
  await expect(layout.getByRole("switch", { name, exact: true })).toBeHidden();
  await expect(summary).toContainText("Not saved");
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(summary).not.toContainText("Not saved");
});

test("\"Save map only\" keeps the answers and the map and starts nothing", async ({ page }) => {
  await guest(page, "nicha", { returning: true });
  const before = await stored(page);
  await page.getByRole("button", { name: "Same as last time" }).click();
  await page.getByRole("button", { name: "Save map only" }).click();
  await expect(step(page, /Body map/)).toContainText("Done");
  await expect(step(page, /Massage/)).not.toContainText("In progress");
  expect((await stored(page)).slice(before.length)).toEqual([{ formKey: "massageq", complete: true }]);
});

test("two taps on \"Start massage\" at the body map start once and write the answers once", async ({ page }) => {
  await guest(page, "nicha", { returning: true });
  let starts = 0;
  await onStart(page, async (route) => { starts += 1; await route.fallback(); });
  const before = await stored(page);
  await page.getByRole("button", { name: "Same as last time" }).click();
  await page.getByRole("button", { name: "Start massage" }).dblclick();
  await expect(step(page, /Massage/)).toContainText("In progress");
  expect(starts).toBe(1);
  expect((await stored(page)).slice(before.length)).toEqual([{ formKey: "massageq", complete: true }]);
});

test("a Yes from before the start that nobody read stays on the running visit, and Finish waits until it is read", async ({ page }) => {
  await guest(page, "anna");
  await page.getByRole("button", { name: "Mark arrived" }).click();
  await page.getByRole("button", { name: "Save map", exact: true }).click();
  await answer(page, "care", "Yes");
  await question(page, "care").getByRole("textbox").fill("Pregnant, 5 months");
  await page.getByRole("button", { name: "Start anyway" }).click();
  await expect(page.getByRole("button", { name: "Start with this warning" })).toBeVisible();
  // In the calendar meanwhile: taken off the booking, the treatment started, and put back on it.
  await page.evaluate(async () => {
    const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture, customerId = fixture.customers.anna;
    const appointmentId = (await fixture.visitsToday()).find((visit) => visit.customerId === customerId)!.visit.slice(2);
    fixture.as("owner", "/admin/today");
    // The page's own taps moved the booking's revision; the fixture has no read of it.
    const link = async (to: string | null) => {
      for (let expectedRevision = 1; expectedRevision < 9; expectedRevision++) {
        const done = await fixture.write("services/commands/setAppointmentAttendee:setAppointmentAttendee", { appointmentId, customerId: to, expectedRevision, reason: "Example" }).then(() => true, () => false);
        if (done) return;
      }
      throw new Error("Not linked");
    };
    await link(null);
    await fixture.write("services/commands/updateAppointmentStatus:updateAppointmentStatus", { appointmentId, status: "in_service" });
    await link(customerId);
    fixture.as("owner", `/admin/customers/${customerId}`);
  });
  const late = page.getByRole("group", { name: "Answered before the start" });
  await expect(late).toContainText("Needs care. Ask before treatment");
  const finish = page.getByRole("button", { name: "Finish massage" });
  await finish.click();
  await expect(page.getByRole("alert").filter({ hasText: "Something was answered that must be read first. Read it, then finish." })).toBeVisible();
  await late.getByRole("button", { name: "I’ve read it" }).click();
  await expect(late).toHaveCount(0);
  await expect(page.getByText(/read the new warning while it ran/)).toBeVisible();
  await finish.click();
  await expect(step(page, /Massage/)).toContainText("Done");
});
