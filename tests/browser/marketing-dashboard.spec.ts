import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/*
 * Release 3b marketing dashboard in a real browser (marketing-dashboard-fixture.tsx): every scenario
 * at phone, iPad, iPad landscape and desktop widths in light and dark, with axe, no sideways page
 * scroll and keyboard checks. Set MARKETING_EVIDENCE to a folder to keep screenshots.
 */

const WIDTHS = [390, 820, 1180, 1440];
const SCENARIOS = ["normal", "first-run", "untracked", "loading", "error", "no-spend", "refunds", "truncated"] as const;
const EVIDENCE = process.env.MARKETING_EVIDENCE;

async function open(page: Page, width: number, scenario: string, theme: "light" | "dark") {
  await page.setViewportSize({ width, height: width < 1024 ? 900 : 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/tests/browser/marketing-dashboard.html?case=${scenario}${theme === "dark" ? "&theme=dark" : ""}`);
  await expect(page.getByRole("heading", { name: "Marketing dashboard" })).toBeAttached();
}

async function expectNoSideScroll(page: Page, width: number) {
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), "page scroll width").toBeLessThanOrEqual(width);
}

async function expectAccessible(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect.soft(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), `axe (${label})`).toEqual([]);
}

/** Export CSV: a toolbar button from 640 px, in ⋯ on a phone. */
async function openExport(page: Page, width: number) {
  if (width >= 640) return page.getByRole("button", { name: "Export CSV" }).click();
  await page.getByRole("button", { name: "More dashboard actions" }).click();
  await page.getByRole("menuitem", { name: "Export CSV" }).click();
}

async function shot(page: Page, name: string, fullPage = true) {
  if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/${name}.png`, fullPage });
}

for (const theme of ["light", "dark"] as const) {
  for (const width of WIDTHS) {
    for (const scenario of SCENARIOS) {
      test(`${scenario} fits at ${width}px (${theme})`, async ({ page }) => {
        await open(page, width, scenario, theme);
        if (scenario === "loading") await expect(page.getByRole("status").filter({ hasText: "Loading marketing results" })).toBeAttached();
        if (scenario === "error") await expect(page.getByRole("alert")).toContainText("Couldn’t load marketing results");
        if (scenario === "first-run") await expect(page.getByText("No marketing activity in the selected dates")).toBeVisible();
        if (scenario === "untracked") {
          // Sales before the first campaign: the figures and export, with the setup steps beside them.
          await expect(page.getByRole("status").filter({ hasText: "No campaigns or links yet" })).toBeVisible();
          await expect(page.getByRole("link", { name: "Create a campaign" })).toBeVisible();
          await expect(page.getByText("Business total").first()).toBeVisible();
          if (width >= 640) await expect(page.getByRole("button", { name: "Export CSV" })).toBeEnabled();
          else {
            await page.getByRole("button", { name: "More dashboard actions" }).click();
            await expect(page.getByRole("menuitem", { name: "Export CSV" })).toBeEnabled();
            await page.keyboard.press("Escape");
          }
          await expect(page.getByText("No marketing activity in the selected dates")).toHaveCount(0);
        }
        if (scenario === "truncated") await expect(page.getByText("These figures are incomplete")).toBeVisible();
        if (scenario === "refunds") await expect(page.getByRole("heading", { name: "Money in and out" })).toBeVisible();
        if (["normal", "untracked", "no-spend", "refunds", "truncated"].includes(scenario)) {
          await expect(page.getByRole("heading", { name: "Breakdown" })).toBeVisible();
          // The table where every column fits (iPad landscape up here), cards below; never cut off at the side.
          const table = page.locator("#breakdown table");
          await expect(table).toBeVisible({ visible: width >= 1024 });
          if (width >= 1024) expect.soft(await table.evaluate((t) => t.parentElement!.scrollWidth - t.parentElement!.clientWidth), "table cut off").toBeLessThanOrEqual(0);
        }
        if (scenario === "no-spend") await expect(page.getByRole("button", { name: "Add spend" }).first()).toBeVisible();
        await expectNoSideScroll(page, width);
        await expectAccessible(page, `${scenario} ${width} ${theme}`);
        await shot(page, `${scenario}-${width}-${theme}`);
      });
    }

    test(`sales sheet and export dialog fit at ${width}px (${theme})`, async ({ page }) => {
      await open(page, width, "normal", theme);
      await page.getByRole("tab", { name: "Link" }).click();
      await page.getByRole("button", { name: /^\/a1\b.*Show sales/ }).locator("visible=true").first().click();
      const sheet = page.getByRole("dialog", { name: "/a1" });
      await expect(sheet).toContainText("2 sales with refunds reduced net by ฿9,600.");
      const box = (await sheet.boundingBox())!;
      expect.soft(box.x + box.width, "sheet inside the window").toBeLessThanOrEqual(width + 1);
      await expectAccessible(page, `sheet ${width} ${theme}`);
      await shot(page, `sheet-a1-${width}-${theme}`, false);
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();

      await openExport(page, width);
      const dialog = page.getByRole("dialog", { name: "Export CSV" });
      await dialog.getByText("File metadata", { exact: true }).click();
      await expect(dialog.getByText("# Time zone: Asia/Bangkok")).toBeVisible();
      await dialog.getByText("All filtered sales").click();
      const preview = dialog.getByTestId("csv-preview");
      await expect(preview.getByRole("columnheader").first()).toHaveText("Kind");
      await expect(preview.getByRole("cell").first()).toBeVisible();
      await expectAccessible(page, `export ${width} ${theme}`);
      await shot(page, `export-${width}-${theme}`, false);
      const download = page.waitForEvent("download");
      await dialog.getByRole("button", { name: "Download CSV" }).click();
      expect((await download).suggestedFilename()).toBe("marketing-sales-cohort-2026-10-08-to-2026-11-06.csv");
    });
  }
}

for (const width of [390, 820, 1440]) for (const theme of ["light", "dark"] as const) {
  test(`how it was paid and what was given away: whole amounts, and a tap names who and which bill, at ${width}px (${theme})`, async ({ page }) => {
    await open(page, width, "given-away", theme);
    await expect(page.getByTestId("money-by-method")).toContainText(/Cash|Card|Transfer/);
    const given = page.getByTestId("given-away");
    // Closed it is one line, two on a phone, and says what stands nowhere else.
    expect((await given.boundingBox())!.height).toBeLessThan(width === 390 ? 80 : 50);
    await expect(given.getByRole("button")).toHaveCount(0);
    await given.getByText("staff discounts ฿3,125, custom prices ฿800, goodwill 1 session + ฿1,200").click();
    await expect(given).toContainText(/Coupons.*฿5,400.*Staff discounts.*฿3,125.*Refunds.*฿12,070/s);
    await expect(given).toContainText("Villa prices agreed for 2 stays: ฿105,000, list price ฿124,000");
    await expect(given.getByRole("link")).toHaveCount(0);
    await given.getByRole("button", { name: /Staff discounts/ }).click();
    const rows = given.getByRole("list", { name: "Staff discounts" });
    await expect(rows.getByRole("link", { name: "Order #121" })).toHaveAttribute("href", "#order-o2");
    await expect(rows).toContainText(/Mint.*฿2,500.*Beam.*฿625/s);
    expect(await given.locator("li, p, span").evaluateAll((all) => all.filter((one) => one.clientWidth > 0 && one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent))).toEqual([]);
    await expectNoSideScroll(page, width);
    await expectAccessible(page, `given away ${width} ${theme}`);
    if (EVIDENCE) for (const part of ["money-by-method", "given-away"]) await page.getByTestId(part).screenshot({ path: `${EVIDENCE}/${part}-${width}-${theme}.png`, animations: "disabled" });
  });
}

test("a below-fold tab list does not scroll the dashboard away from its toolbar", async ({ page }) => {
  await open(page, 1440, "normal", "light");
  await page.getByRole("tablist", { name: "Breakdown by" }).waitFor();
  const scroll = await page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return window.scrollY;
  });
  expect(scroll).toBe(0);
  await expect(page.getByRole("button", { name: /^Dates:/ })).toBeInViewport();
});

test("metric explanations and the Finance view", async ({ page }) => {
  await open(page, 1440, "normal", "light");
  // Metric definitions sheet is deleted (335); explanations live on each figure and the tracking bar.
  await expect(page.getByRole("button", { name: "Metric definitions" })).toHaveCount(0);
  await page.getByRole("button", { name: "About tracked net", exact: true }).click();
  await expect(page.getByRole("tooltip")).toContainText("not profit");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "About return on ad spend" }).click();
  await expect(page.getByRole("tooltip")).toContainText("spend");
  await page.keyboard.press("Escape");
  // Pressing a tracking bar segment shows what it counts.
  const trackedBar = page.getByRole("list", { name: "Net collected by tracking" }).getByRole("button", { name: /^Tracked links/ });
  await trackedBar.click();
  await expect(trackedBar).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("status").filter({ hasText: "campaign link or a QR code scanned at checkout" })).toBeVisible();
  await page.getByRole("radio", { name: "Finance" }).click();
  await expect(page.getByRole("heading", { name: "Money in and out" })).toBeVisible();
  expect(JSON.parse((await page.locator("body").getAttribute("data-requests")) ?? "[]").at(-1).basis).toBe("cash");
});

test("phone Finance leads with business net before tracking setup", async ({ page }) => {
  await open(page, 360, "untracked", "light");
  await page.getByRole("radio", { name: "Finance" }).click();
  const net = page.getByText("Business net", { exact: true });
  const setup = page.getByRole("status").filter({ hasText: "No campaigns or links yet" });
  await expect(net).toBeVisible();
  await expect(setup).toBeVisible();
  expect((await net.boundingBox())!.y).toBeLessThan((await setup.boundingBox())!.y);
});

test("drill-down, chart table and range presets work from the keyboard", async ({ page }) => {
  await open(page, 1440, "normal", "light");
  // Everything up to the breakdown rows is reachable with Tab.
  const reached = new Set<string>();
  for (let i = 0; i < 70; i++) {
    await page.keyboard.press("Tab");
    reached.add(await page.evaluate(() => (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || "").trim().slice(0, 40)));
  }
  for (const name of ["About tracked net", "Export CSV", "Show as table", "Facebook"]) expect.soft([...reached].some((x) => x.startsWith(name)), name).toBe(true);

  await page.getByRole("button", { name: /^Facebook\b.*Show campaigns/ }).first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("navigation", { name: "Drill-down" })).toContainText("All sources");
  await expect(page.getByRole("heading", { name: "Breakdown · Campaigns for Facebook" })).toBeFocused();
  await page.getByRole("button", { name: /^Facebook · November escape\b.*Show links/ }).first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("navigation", { name: "Drill-down" })).toContainText("Facebook · November escape");
  await page.getByRole("button", { name: /^\/f1\b.*Show sales/ }).first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "/f1" })).toBeVisible();
  await page.getByRole("button", { name: "Open booking" }).first().focus();
  await page.keyboard.press("Enter");
  expect(JSON.parse((await page.locator("body").getAttribute("data-stays")) ?? "[]")).toHaveLength(1);
  await page.keyboard.press("Escape");
  await shot(page, "drill-nov-escape-1440-light");

  await page.getByRole("button", { name: "Show as table" }).click();
  await expect(page.getByRole("table", { name: /Net collected by source, daily/ })).toBeVisible();

  await page.getByRole("button", { name: /^Dates:/ }).click();
  await page.getByRole("button", { name: /^Last 7 days/ }).click();
  await expect(page.getByRole("button", { name: /^Dates: Last 7 days/ })).toBeVisible();
  expect(JSON.parse((await page.locator("body").getAttribute("data-requests")) ?? "[]").at(-1).range).toEqual({ preset: "last7", from: "2026-10-31", to: "2026-11-06" });
});

test("the range is remembered on this device, Last week included, and attribution sits beside report scope", async ({ page }) => {
  await open(page, 1180, "normal", "light");
  await expect(page.getByRole("button", { name: /^Dates: Last 30 days/ })).toBeVisible();
  // The applied attribution is adjacent to the report scope.
  await expect(page.getByRole("radio", { name: "First touch" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Attribution/ }).click();
  await page.getByRole("radio", { name: "First touch" }).click();
  // The money moved to the first of the two links.
  await expect(page.locator('[data-slot="attribution-timeline"]')).toContainText(/credited to \/\S+, the first link opened/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Attribution · First touch" })).toBeVisible();

  await page.getByRole("button", { name: /^Dates:/ }).click();
  await page.getByRole("button", { name: /^Last week/ }).click();
  expect(JSON.parse((await page.locator("body").getAttribute("data-requests")) ?? "[]").at(-1).range).toEqual({ preset: "lastweek", from: "2026-10-26", to: "2026-11-01" });
  await page.reload();
  await expect(page.getByRole("button", { name: /^Dates: Last week/ })).toBeVisible();
  await shot(page, "remembered-last-week-1180-light", false);
});

/*
 * Before the dashboard simplification, on a phone, 8 controls stood before the first number
 * (dates, property, Marketing, Finance, View options, Definitions, Export CSV, Refresh) and the
 * context line ended "(last_touch_30d@1)".
 */
const BEFORE_PHONE_CONTROLS_BEFORE_FIGURES = 8;

for (const width of [390, 1180]) {
  test(`controls before the first figure, and attribution in words (${width}px)`, async ({ page }) => {
    await open(page, width, "normal", "light");
    const kpi = page.locator('section[aria-labelledby="kpi-title"]');
    await expect(kpi).toBeVisible();
    const before = await kpi.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const selector = "button, a[href], input:not([type=hidden]), select, [role=radio], [role=combobox]";
      return Array.from(document.querySelectorAll(selector)).filter((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && node.checkVisibility() && !node.parentElement?.closest(selector) && r.top < top;
      }).length;
    });
    await expect(page.getByText("last_touch_30d@1")).toHaveCount(0);
    await expect(page.getByText("Last touch · 30 days")).toHaveCount(0);
    if (width < 640) {
      expect((await page.getByRole("button", { name: /^Dates:/ }).boundingBox())!.width).toBeGreaterThan(140);
      expect((await page.getByRole("combobox", { name: "Property", exact: true }).boundingBox())!.width).toBeGreaterThan(140);
      // Dates, property, Marketing, Finance, attribution, breakdown jump, ⋯.
      expect(before).toBe(7);
      const attribution = page.getByRole("button", { name: "Attribution · Last touch", exact: true });
      await expect(attribution).toBeVisible();
      await attribution.click();
      await expect(page.getByRole("radiogroup", { name: "Attribution" })).toBeVisible();
      await page.keyboard.press("Escape");
      expect(before).toBeLessThan(BEFORE_PHONE_CONTROLS_BEFORE_FIGURES);
      await expect(page.getByRole("button", { name: "Export CSV" })).toBeHidden();
      await expect(page.getByRole("button", { name: "Metric definitions" })).toHaveCount(0);
      await page.getByRole("button", { name: "More dashboard actions" }).click();
      await expect(page.getByRole("menuitem")).toHaveText(["Refresh", "Export CSV"]);
      await page.getByRole("menuitem", { name: "Refresh" }).click();
      await expect(page.getByRole("menu")).toHaveCount(0);
    } else {
      expect(before).toBe(8);
      await expect(page.getByRole("button", { name: "More dashboard actions" })).toBeHidden();
    }
  });
}

test("the jump, drill back and date inspector move keyboard focus", async ({ page }) => {
  await open(page, 1280, "normal", "light");
  await page.setViewportSize({ width: 1280, height: 800 });
  const jump = page.getByRole("link", { name: "Jump to breakdown" });
  await expect(jump).toBeInViewport();
  await jump.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Breakdown", exact: true })).toBeFocused();

  const source = page.getByRole("button", { name: /^Facebook\b.*Show campaigns/ }).first();
  await source.press("Enter");
  await expect(page.getByRole("heading", { name: "Breakdown · Campaigns for Facebook" })).toBeFocused();
  await page.getByRole("button", { name: "All sources" }).press("Enter");
  await expect(source).toBeFocused();

  const chart = page.getByRole("region", { name: "Net collected by source" });
  await chart.getByRole("button", { name: "Inspect dates" }).press("Enter");
  const dates = chart.getByRole("combobox", { name: "Inspect date" });
  await expect(dates).toBeFocused();
  const initial = await dates.innerText();
  await dates.press("ArrowDown");
  await expect(dates).not.toHaveText(initial);
  await dates.press("ArrowUp");
  await expect(dates).toHaveText(initial);
  await expect(chart.getByRole("status")).toContainText("Total");
  await chart.getByRole("button", { name: "Close date inspector" }).press("Enter");
  await expect(chart.getByRole("group", { name: /^Net collected by source\./ })).toBeFocused();
});

for (const width of [360, 390, 430]) {
  test(`phone secondary metrics use one divided list with in-place definitions (${width}px)`, async ({ page }) => {
    await open(page, width, "normal", "light");
    const list = page.locator('[data-slot="secondary-metrics"]');
    await expect(list).toBeVisible();
    const items = list.locator('[data-slot="stat"]');
    await expect(items).toHaveCount(5);

    // Every secondary metric stacks in a single column inside one divided container.
    const boxes = await items.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()));
    for (let i = 1; i < boxes.length; i++) {
      expect(Math.abs(boxes[i].left - boxes[0].left)).toBeLessThanOrEqual(1);
      expect(boxes[i].top).toBeGreaterThanOrEqual(boxes[i - 1].bottom - 1);
    }

    const paidButton = list.getByRole("button", { name: "About paid bookings" });
    await expect(paidButton).toHaveAttribute("aria-expanded", "false");
    const paidDefId = (await paidButton.getAttribute("aria-controls"))!;
    const paidDef = page.locator(`#${paidDefId}`);
    await expect(paidDef).toBeHidden();

    await paidButton.click();
    await expect(paidButton).toHaveAttribute("aria-expanded", "true");
    await expect(paidDef).toBeVisible();
    await expect(paidDef).toContainText("132 of 179 paid stays came from tracked links");
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    // Expanding a definition keeps the associated number above it.
    const [amountBox, defBox, itemBox] = await Promise.all([
      items.nth(1).getByText("132", { exact: true }).boundingBox(),
      paidDef.boundingBox(),
      items.nth(1).boundingBox(),
    ]);
    expect(defBox!.y).toBeGreaterThanOrEqual(amountBox!.y + amountBox!.height);
    expect(defBox!.y + defBox!.height).toBeLessThanOrEqual(itemBox!.y + itemBox!.height + 1);

    await expectNoSideScroll(page, width);
    await expectAccessible(page, `phone-secondary-metrics-${width}`);

    await paidButton.click();
    await expect(paidButton).toHaveAttribute("aria-expanded", "false");
    await expect(paidDef).toBeHidden();
  });
}

test("refund-heavy dashboard shows every signed source without a proportion strip", async ({ page }) => {
  await open(page, 1180, "negative-net", "light");
  const kpis = page.getByRole("region", { name: "Money in and out", exact: true });
  await expect(kpis.getByText("Refunds exceed income for some sources.", { exact: true })).toBeVisible();
  await expect(kpis.getByRole("img", { name: /^Net collected by tracking:/ })).toHaveCount(0);
  const breakdown = kpis.getByRole("list", { name: "Net collected by tracking", exact: true });
  await expect(breakdown.getByRole("listitem")).toHaveCount(4);
  for (const [label, amount] of [["Tracked links", "฿1,000"], ["Not tracked", "฿2,000"], ["Staff-entered", "-฿3,000"], ["Messaging", "-฿500"]]) {
    const row = breakdown.getByRole("listitem").filter({ hasText: label });
    await expect(row.getByText(amount, { exact: true })).toBeVisible();
  }
});

for (const width of [390, 1440]) {
  for (const scenario of ["compare", "compare-finance"] as const) {
    test(`${scenario}: each figure shows its change against the period before (${width}px)`, async ({ page }) => {
      await open(page, width, scenario, "light");
      await expect(page.locator('[data-slot="compared-with"]')).toContainText(/^Change vs /);
      const changes = page.locator('[data-slot="period-change"]');
      expect(await changes.count()).toBeGreaterThan(3);
      // Never colour alone: every change carries an icon and words for screen readers.
      for (const change of await changes.all()) {
        await expect(change.locator("svg")).toHaveCount(1);
        await expect(change.locator(".sr-only")).toHaveText(/^(Up|Down|No change|New)/);
      }
      await expectNoSideScroll(page, width);
      await expectAccessible(page, `${scenario} ${width}`);
      await shot(page, `${scenario}-${width}`);
    });
  }

  test(`notes fold into one line that opens in place (${width}px)`, async ({ page }) => {
    await open(page, width, "notes", "light");
    const fold = page.getByRole("button", { name: /^3 notes\b.*These figures are incomplete/ });
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("2 sales in another currency are left out. Figures are THB only.")).toBeHidden();
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("2 sales in another currency are left out. Figures are THB only.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Show all properties" })).toBeVisible();
    await expectNoSideScroll(page, width);
    await expectAccessible(page, `notes ${width}`);
    await shot(page, `notes-open-${width}`);
  });
}

test("dates that run to today compare both periods through yesterday", async ({ page }) => {
  await open(page, 1180, "compare-today", "light");
  await expect(page.locator('[data-slot="compared-with"]')).toContainText(/^Change to yesterday: 8 Oct.*6 Nov 2026 vs 8 Sep.*7 Oct 2026/);
  expect(await page.locator('[data-slot="period-change"]').count()).toBeGreaterThan(3);
  await expectAccessible(page, "compare-today 1180");
  await shot(page, "compare-today-1180");
  await page.getByRole("button", { name: "About the change" }).click();
  await expect(page.getByRole("tooltip")).toContainText("Today isn’t over, so both periods end yesterday");
  await expect(page.getByRole("tooltip")).toContainText("On sale dates, the later period has had less time");
});

test("notes-open opens on the unfolded notes", async ({ page }) => {
  await open(page, 1180, "notes-open", "light");
  await expect(page.getByRole("button", { name: /^3 notes/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("2 sales in another currency are left out. Figures are THB only.")).toBeVisible();
});

test("a campaign link opens the dashboard drilled into that campaign and keeps the scope in the address", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/marketing-dashboard.html?breakdown=campaign&campaign=c-fb-nov");
  const crumbs = page.getByRole("navigation", { name: "Drill-down" });
  await expect(crumbs.getByRole("button", { name: "All campaigns" })).toBeVisible();
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText("Facebook · November escape");
  await expect(page.locator("#breakdown").getByText("Ads 1 · November escape").first()).toBeVisible();
  // Sorting and going back are written to the address, so Back and a shared link land here again.
  await page.locator("#breakdown").getByRole("button", { name: /^Sessions/ }).first().click();
  await expect(page).toHaveURL(/[?&]sort=sessions\b/);
  await crumbs.getByRole("button", { name: "All campaigns" }).click();
  await expect(page).not.toHaveURL(/[?&]campaign=/);
  await expect(page).toHaveURL(/[?&]breakdown=campaign\b/);
  await shot(page, "deep-link-campaign");
});

test("a Told staff link opens the dashboard on the desk's Heard from answers", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/marketing-dashboard.html?scenario=told-staff&breakdown=source&told=told");
  const crumbs = page.getByRole("navigation", { name: "Drill-down" });
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText("Told staff");
  const breakdown = page.locator("#breakdown");
  await expect(breakdown.getByText("Phone").first()).toBeVisible();
  await expect(breakdown.getByText("Walk-in").first()).toBeVisible();
  await crumbs.getByRole("button", { name: "All sources" }).click();
  await expect(page).not.toHaveURL(/[?&]told=/);
  await expect(page).toHaveURL(/[?&]breakdown=source\b/);
});

test("a link's row opens the dashboard on that link's sales", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/browser/marketing-dashboard.html?breakdown=link&link=l-a1");
  const sheet = page.getByRole("dialog", { name: "/a1" });
  await expect(sheet).toContainText("2 sales with refunds reduced net by ฿9,600.");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/[?&]link=/);
  await expect(page.getByRole("tab", { name: "Link", selected: true })).toBeVisible();
});
