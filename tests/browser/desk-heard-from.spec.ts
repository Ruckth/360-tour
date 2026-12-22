import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { DESK_VIEWPORTS, Taps, openDesk } from "./helpers/desk-taps";

/*
 * Desk "Heard from" (marketing quick tasks M5): how a desk or phone guest heard of us, recorded in one
 * tap in New booking and set or changed in the stay's Source, with its own "Told staff" row on the
 * Dashboard. Each case opens on its fixture scenario (booking-desk-fixture.tsx, marketing-dashboard-fixture.tsx).
 */
test.use({ timezoneId: "Asia/Bangkok" });

const calls = (page: Page) => page.evaluate(() => window.desk.calls());
const ready = (page: Page, scenario: string) => expect(page.locator("body")).toHaveAttribute("data-scenario-ready", scenario, { timeout: 15_000 });

for (const [size, viewport] of Object.entries(DESK_VIEWPORTS)) {
  test.describe(`desk source at ${size} size`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
    });

    test("New booking: Heard from is one optional tap, and tapping the picked answer clears it", async ({ page }) => {
      await openDesk(page, "?scenario=new-booking-heard-from");
      await ready(page, "new-booking-heard-from");
      const dialog = page.getByRole("dialog", { name: "New booking" });
      const chips = dialog.getByRole("group", { name: "Heard from (optional)" });
      await expect(chips.getByRole("button")).toHaveText(["Walk-in", "Phone", "LINE", "Facebook", "Instagram", "Google", "Friend", "Partner"]);
      await expect(chips.getByRole("button", { pressed: true })).toHaveText(["Phone"]);
      // Changing the answer: one tap, nothing to scroll to.
      const t = new Taps(page);
      await t.tap(chips.getByRole("button", { name: "LINE" }), "LINE");
      expect(t.summary()).toMatchObject({ taps: 1, typed: 0, scrolls: 0 });
      await expect(chips.getByRole("button", { pressed: true })).toHaveText(["LINE"]);
      await chips.getByRole("button", { name: "LINE" }).click();
      await expect(chips.getByRole("button", { pressed: true })).toHaveCount(0);
    });

    test("stay with no answer: the chips show in Source and one tap saves and folds them", async ({ page }) => {
      await openDesk(page, "?scenario=stay-heard-from");
      await ready(page, "stay-heard-from");
      const sheet = page.getByRole("dialog", { name: "Ken Tanaka", exact: true });
      const source = sheet.getByTestId("booking-heard-from");
      const chips = source.getByRole("group", { name: "Heard from" });
      await expect(chips.getByRole("button", { pressed: true })).toHaveCount(0);
      const t = new Taps(page);
      await t.tap(chips.getByRole("button", { name: "Walk-in" }), "Walk-in");
      expect(t.summary()).toMatchObject({ taps: 1, scrolls: 0 });
      expect((await calls(page)).filter((call) => call.name === "setHeardFrom").map((call) => call.args)).toEqual([
        { bookingId: expect.any(String), heardFrom: "walk_in" },
      ]);
      // The answer line shows what was saved; the confirmation is for screen readers only.
      await expect(source.getByRole("status")).toHaveText("Saved: Walk-in.");
      await expect(source.getByRole("status")).toHaveClass(/\bsr-only\b/);
      await expect(chips).toHaveCount(0);
      await expect(source.getByText("Walk-in", { exact: true })).toBeVisible();
      await expect(source.getByRole("button", { name: "Change" })).toBeVisible();
    });

    test("stay with an answer: one line with Change, and the picked chip clears it", async ({ page }) => {
      await openDesk(page, "?scenario=stay-heard-from-set");
      await ready(page, "stay-heard-from-set");
      const source = page.getByRole("dialog", { name: "Maya Lin", exact: true }).getByTestId("booking-heard-from");
      await expect(source).toContainText("Heard fromLINE");
      await expect(source.getByRole("group", { name: "Heard from" })).toHaveCount(0);
      // Change opens the chips; Done folds them again without saving anything.
      await source.getByRole("button", { name: "Change" }).click();
      const chips = source.getByRole("group", { name: "Heard from" });
      await expect(chips.getByRole("button", { pressed: true })).toHaveText(["LINE"]);
      await expect(source.getByRole("button", { name: "Done" })).toHaveAttribute("aria-expanded", "true");
      await source.getByRole("button", { name: "Done" }).click();
      await expect(chips).toHaveCount(0);
      await expect(source.getByText("LINE", { exact: true })).toBeVisible();
      await source.getByRole("button", { name: "Change" }).click();
      await chips.getByRole("button", { name: "LINE" }).click();
      await expect(source.getByRole("status")).toHaveText("Answer cleared.");
      expect((await calls(page)).filter((call) => call.name === "setHeardFrom").map((call) => call.args)).toEqual([
        { bookingId: expect.any(String), heardFrom: null },
      ]);
      await expect(chips.getByRole("button", { pressed: true })).toHaveCount(0);
    });

    test("stay from a tracked link: the link stays its source, one tap to the campaign's results", async ({ page }) => {
      await openDesk(page, "?scenario=stay-tracked-link");
      await ready(page, "stay-tracked-link");
      const sheet = page.getByRole("dialog", { name: "Lena Fischer", exact: true });
      await expect(sheet.getByTestId("booking-marketing-source")).toContainText("/ig-bio · instagram / social");
      await expect(sheet.getByTestId("booking-heard-from")).toHaveCount(0);
      await expect(sheet.getByRole("link", { name: "Campaign results" })).toHaveAttribute("href", "/admin/marketing/dashboard?breakdown=campaign&campaign=fxcampsongkran");
    });
  });
}

for (const width of [390, 1440]) {
  test(`Dashboard: Told staff is its own row and splits by answer at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 1024 ? 900 : 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/tests/browser/marketing-dashboard.html?case=told-staff");
    // At phone size the tracking parts sit in a closed "Tracking breakdown" disclosure.
    if (width < 640) await page.locator("summary").filter({ hasText: "Tracking breakdown" }).filter({ visible: true }).click();
    const tracking = page.getByRole("list", { name: "Net collected by tracking" }).filter({ visible: true });
    await expect(tracking).toContainText("Told staff");
    // Its tone is neutral: never a chart series colour (tracked sources, Other) or another tracking part.
    const clashes = await tracking.locator("li", { hasText: "Told staff" }).locator("span[aria-hidden]").evaluate((dot) => {
      const told = getComputedStyle(dot).backgroundColor;
      return ["--primary", "--chart-s0", "--chart-s0b", "--chart-s1", "--chart-s2", "--chart-s3", "--chart-s4", "--chart-s5"].filter((token) => {
        const probe = document.createElement("span");
        probe.style.background = `var(${token})`;
        dot.parentElement!.append(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color === told;
      });
    });
    expect(clashes).toEqual([]);
    const row = page.locator("[data-drill-row='told:told']").filter({ visible: true });
    await expect(row).toContainText("Told staff");
    await row.click();
    const breakdown = page.getByRole("region", { name: /^Breakdown/ });
    await expect(breakdown.getByRole("heading", { name: "Breakdown · Answers for Told staff" })).toBeVisible();
    const answers = breakdown.locator("[data-drill-row^='heard:']").filter({ visible: true });
    await expect(answers).toHaveCount(6);
    const names = await answers.evaluateAll((rows) => rows.map((el) => el.dataset.drillRow).sort());
    expect(names).toEqual(["heard:friend", "heard:google", "heard:instagram", "heard:line", "heard:phone", "heard:walk_in"]);
    await expect(breakdown.getByRole("navigation", { name: "Drill-down" })).toContainText("Told staff");
    await expect(breakdown).toContainText("Total for Told staff");
    // Back to the top: the row is still pinned under the tracked sources.
    await breakdown.getByRole("button", { name: "All sources" }).click();
    await expect(row).toBeVisible();
  });
}

test("Dashboard: the told-staff-answers scenario opens on the answers", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/marketing-dashboard.html?case=told-staff-answers");
  await expect(page.getByRole("heading", { name: "Breakdown · Answers for Told staff" })).toBeVisible();
});

const axeViolations = async (page: Page, include?: string) => {
  const builder = new AxeBuilder({ page });
  const { violations } = await (include ? builder.include(include) : builder).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
};

// The new desk states in light and dark: no axe findings on the chips or the Source answer.
for (const theme of ["light", "dark"] as const) {
  for (const [scenario, include] of [
    ["new-booking-heard-from", "[data-testid='heard-from-chips']"],
    ["stay-heard-from", "[data-testid='booking-heard-from']"],
    ["stay-heard-from-set", "[data-testid='booking-heard-from']"],
  ] as const) {
    test(`${scenario} passes axe (${theme})`, async ({ page }) => {
      await page.setViewportSize(DESK_VIEWPORTS.phone);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openDesk(page, `?scenario=${scenario}${theme === "dark" ? "&theme=dark" : ""}`);
      await ready(page, scenario);
      await expect(page.locator(include)).toBeVisible();
      expect(await axeViolations(page, include)).toEqual([]);
    });
  }
}

// The Told staff cases at every dashboard width, light and dark: no sideways scroll, no axe findings.
for (const theme of ["light", "dark"] as const) {
  for (const width of [390, 820, 1180, 1440]) {
    for (const scenario of ["told-staff", "told-staff-answers"]) {
      test(`${scenario} fits at ${width}px (${theme})`, async ({ page }) => {
        await page.setViewportSize({ width, height: width < 1024 ? 900 : 1000 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(`/tests/browser/marketing-dashboard.html?case=${scenario}${theme === "dark" ? "&theme=dark" : ""}`);
        await expect(page.locator("[data-drill-row^='told:'], [data-drill-row^='heard:']").filter({ visible: true }).first()).toBeVisible();
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), "page scroll width").toBeLessThanOrEqual(width);
        expect.soft(await axeViolations(page), `axe (${scenario} ${width} ${theme})`).toEqual([]);
      });
    }
  }
}
