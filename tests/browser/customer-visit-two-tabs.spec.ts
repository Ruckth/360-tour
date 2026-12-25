import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { step } from "./customer-visit/steps";

/* A form or panel is open while something changes on another screen: what was typed or signed is never saved on what it wasn't about. */
type Fixture = {
  as: (person: string, href?: string) => void;
  customers: Record<string, string>;
  visitsToday: () => Promise<{ visit: string; name: string; service: string }[]>;
  write: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  refresh: () => Promise<unknown>;
};
type Holder = { visitFixture: Fixture };
/** The news of it, which a live page gets by itself. */
const refresh = (page: Page) => page.evaluate(async () => { await (window as unknown as Holder).visitFixture.refresh(); });
/** Writes by another screen of the same person, in the moment before `name` reaches the server: this page hasn't heard of them. */
async function justBefore(page: Page, name: string, writes: [name: string, args: Record<string, unknown>][]) {
  await page.route("**/*", async (route: Route) => {
    const text = route.request().postData();
    if (!text?.includes(`"${name}"`)) return route.fallback();
    const body = JSON.parse(text) as { args: [string, string, Record<string, unknown>] };
    for (const [call, args] of writes.splice(0)) {
      const answer = await route.fetch({ postData: JSON.stringify({ ...body, args: [body.args[0], call, args] }) });
      expect(await answer.text()).not.toContain('"error"');
    }
    await route.continue();
  });
}

async function openAt(page: Page, href: string, switches = "health") {
  await page.goto(`/tests/browser/customer-visit.html?switches=${switches}&as=owner&path=/admin/today`);
  await expect(page.locator("[data-fixture-ready]")).toBeAttached({ timeout: 60_000 });
  const { customers, visits } = await page.evaluate(async (to) => {
    const fixture = (window as unknown as Holder).visitFixture;
    fixture.as("owner", to.replace("SOMCHAI", fixture.customers.somchai));
    return { customers: fixture.customers, visits: await fixture.visitsToday() };
  }, href);
  return { customers, visits };
}
async function sign(page: Page, pad: Locator) {
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 80, { steps: 8 });
  await page.mouse.up();
}

test("a signature on the pad is gone when the agreement changed meanwhile, and Save waits for a new one", async ({ page }) => {
  const { customers } = await openAt(page, "/admin/lab-card?customer=SOMCHAI");
  await page.getByRole("button", { name: "Ask the customer" }).last().click();
  const ask = page.getByRole("dialog", { name: "Agreement to keep health records" });
  await ask.getByRole("button", { name: "English" }).click();
  await ask.getByRole("button", { name: "Sign here" }).click();
  await sign(page, ask.locator("canvas"));
  const consent = { customerId: customers.somchai, wordingVersion: "2026-12-draft-1", language: "en", how: "said_in_person" };
  await justBefore(page, "visits/health:consent", [
    ["visits/health:consent", { ...consent, state: "agreed", seen: null, operationKey: "spoken" }],
    ["visits/health:consent", { ...consent, state: "withdrawn", operationKey: "withdrawn" }],
  ]);
  const save = ask.getByRole("button", { name: "Save signature" });
  await save.click();
  await expect(ask.getByRole("alert")).toHaveText("This changed meanwhile. Ask the customer again.");
  await expect(save).toBeDisabled();
  await refresh(page);
  await sign(page, ask.locator("canvas"));
  await save.click();
  await expect(ask).toBeHidden();
  await expect(page.getByText("Agreed to keep health records (signed)").first()).toBeVisible();
});

test("answers typed in the calendar are kept, and saved only once the changed booking was looked at", async ({ page }) => {
  const { customers, visits } = await openAt(page, "/admin/today", "on");
  const id = visits.find((visit) => visit.service === "Aromatherapy")!.visit.slice(2);
  await page.evaluate((href) => (window as unknown as Holder).visitFixture.as("owner", href), `/admin/staff/calendar?date=2026-12-23&appointment=${id}`);
  const sheet = page.getByRole("dialog", { name: /Appointment/ });
  const scent = sheet.getByLabel(/scent/i).first();
  await expect(scent).toBeVisible({ timeout: 30_000 });
  const pick = async () => { await scent.click(); await page.getByRole("option").nth(2).click(); };
  await pick();
  const picked = await scent.textContent();
  const save = sheet.getByRole("button", { name: "Save service details" });
  await justBefore(page, "services/intake:saveBeforeServiceAnswers", [
    ["services/commands/setAppointmentAttendee:setAppointmentAttendee", { appointmentId: id, customerId: customers.james, expectedRevision: 1, reason: "Came instead" }],
  ]);
  await save.click();
  await expect(sheet.getByText("This appointment is for another guest now. Check, then save.")).toBeVisible();
  await expect(scent).toHaveText(picked!);
  await refresh(page);
  await expect(scent).toHaveText(picked!);
  await save.click();
  await expect(save).toBeDisabled();
  await expect(sheet.getByText("Check, then save.")).toHaveCount(0);
});

test("the booking's answers saved elsewhere meanwhile are looked at before a start puts other ones in their place", async ({ page }) => {
  await page.goto("/tests/browser/customer-visit.html?switches=on&as=therapist&shell=off&path=/admin/today");
  await expect(page.locator("[data-fixture-ready]")).toBeAttached({ timeout: 60_000 });
  /** Writes of the desk while the therapist's page is open. */
  const desk = (name: string, args: Record<string, unknown>) => page.evaluate(async ([call, sent]) => {
    const fixture = (window as unknown as { visitFixture: Fixture & { run: (person: string, name: string, args: Record<string, unknown>) => Promise<unknown> } }).visitFixture;
    const appointmentId = (await fixture.visitsToday()).find((visit) => visit.service === "Aromatherapy")!.visit.slice(2);
    await fixture.run("owner", call, { appointmentId, ...sent });
  }, [name, args] as const);
  await desk("services/commands/updateAppointmentStatus:updateAppointmentStatus", { status: "arrived" });
  await page.evaluate(() => { const { visitFixture } = window as unknown as Holder; visitFixture.as("therapist", `/admin/customers/${visitFixture.customers.anna}`); });
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  // Asked once, by the form on the step: what is picked is the booking's answer too.
  const mine = page.getByRole("radiogroup", { name: "Scent" }).getByRole("radio", { name: "Lemongrass" });
  await mine.click();
  await desk("services/intake:saveBeforeServiceAnswers", { expectedRevision: 1, expectedAppointmentRevision: 2, answers: { scent: "Discuss on arrival" } });
  const start = page.getByRole("button", { name: "Start anyway" });
  await start.click();
  await expect(page.getByText("The booking’s answers changed meanwhile. Check them, then start.")).toBeVisible();
  await expect(page.getByText("Discuss on arrival").first()).toBeVisible();
  // What was tapped here is still there.
  await expect(mine).toBeChecked();
  await start.click();
  await expect(step(page, /Massage/)).toContainText("In progress");
});
