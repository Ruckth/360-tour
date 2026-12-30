import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
async function audit(page: Page, width: number, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  for (const dialog of await page.getByRole("dialog").all()) {
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.y).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(901);
  }
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  if (process.env.CAPTURE_SCREENSHOTS === "1") await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: false });
}
test("phone campaign search keeps its width, the status wraps under it, and both narrow the list", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/tests/browser/marketing-spend.html");
  const search = page.getByRole("searchbox", { name: "Search campaigns" });
  const status = page.getByRole("combobox", { name: "Campaign status" });
  const searchBox = (await search.boundingBox())!;
  const statusBox = (await status.boundingBox())!;
  // The search keeps its 14rem minimum (F-08); the status select drops to the next line instead.
  expect(searchBox.width).toBeGreaterThanOrEqual(224 - 1);
  expect(statusBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height - 1);
  expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(360);
  // "New" fits beside the status on that line instead of taking a third row.
  const newBox = (await page.getByRole("button", { name: "New campaign", exact: true }).boundingBox())!;
  expect(Math.abs(newBox.y - statusBox.y)).toBeLessThanOrEqual(2);
  await status.click();
  await page.getByRole("option", { name: "Paused (0)" }).click();
  await expect(page.getByText("No paused campaigns.")).toBeVisible();
  await status.click();
  await page.getByRole("option", { name: /^Current/ }).click();
  await search.fill("November");
  await expect(page.getByRole("button", { name: /^November escape/ }).first()).toBeVisible();
});

for (const theme of ["light", "dark"]) for (const width of [390, 820, 1180, 1440]) {
  for (const scenario of ["normal", "no-spend"]) test(`add spend ${scenario} ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/marketing-dashboard.html?case=${scenario}&theme=${theme}`);
    const trigger = page.getByRole("button", { name: "Add spend", exact: true }).first();
    await trigger.focus(); await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Add spend", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeVisible();
    await expect(dialog.getByPlaceholder("12,000")).toBeFocused();
    await dialog.getByRole("combobox").click();
    const option = page.getByRole("option").last();
    const campaignName = await option.textContent();
    await option.click();
    await expect(dialog.getByRole("combobox")).toContainText(campaignName!);
    const amount = dialog.getByPlaceholder("12,000");
    await dialog.getByRole("button", { name: "Add spend", exact: true }).click();
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await amount.fill("12.555");
    await dialog.getByRole("button", { name: "Add spend", exact: true }).click();
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.getByText("Enter a positive amount with at most two decimals.", { exact: true })).toBeVisible();
    await audit(page, width, `add-${scenario}-${width}-${theme}`);
    if (width === 390) { const box = (await dialog.boundingBox())!; expect(Math.round(box.y + box.height)).toBe(900); }
    await page.keyboard.press("Escape"); await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click(); await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(trigger).toBeFocused();
    await trigger.click(); await amount.fill("12000");
    await dialog.getByRole("button", { name: "Add spend", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => JSON.parse((await page.locator("body").getAttribute("data-spend")) ?? "[]")[0]).toMatchObject({ amount: 1200000, from: "2026-10-08", to: "2026-11-06" });
  });
  for (const scenario of ["normal", "empty"]) test(`sections ${scenario} ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tests/browser/marketing-spend.html?case=${scenario}&theme=${theme}`);
    await expect(page.getByText(scenario === "empty" ? "No refusals in the last 30 days." : "Not used: the direct offer was better", { exact: true })).toBeVisible();
    await audit(page, width, `refusals-${scenario}-${width}-${theme}`);
    await page.getByRole("button", { name: /^November escape/ }).locator("visible=true").first().focus(); await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText(scenario === "empty" ? "No spend yet. Add it when the invoice arrives." : "฿2,000 over budget", { exact: true })).toBeVisible();
    await sheet.getByRole("heading", { name: /^Spend/ }).scrollIntoViewIfNeeded();
    await audit(page, width, `campaign-${scenario}-${width}-${theme}`);
    const add = sheet.getByRole("button", { name: "Add spend" }); await add.focus(); await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Add spend", exact: true });
    await expect(dialog).toContainText("Enter what November escape cost.");
    await expect(dialog.getByRole("combobox")).toHaveCount(0);
    await audit(page, width, `campaign-add-${scenario}-${width}-${theme}`);
    await dialog.getByPlaceholder("12,000").fill("500");
    await dialog.getByRole("button", { name: "Add spend", exact: true }).click();
    await expect(dialog).toBeHidden(); await expect(add).toBeFocused();
    await expect.poll(async () => JSON.parse((await page.locator("body").getAttribute("data-spend")) ?? "null")).toMatchObject({ campaignId: "c1", amount: 50000, from: "2026-11-01", to: "2026-11-09" });
  });
}

// 2 January: amount, then Enter. Last month is offered over This month only, so Enter never saves dates nobody chose.
for (const [remembered, from, to] of [
  [null, "2026-12-01", "2026-12-31"], ["thisMonth", "2026-12-01", "2026-12-31"],
  ["yesterday", "2027-01-01", "2027-01-01"], ["last7", "2026-12-26", "2027-01-01"], ["lastWeek", "2026-12-21", "2026-12-27"],
] as const) test(`Enter on 2 January with ${remembered ?? "nothing"} remembered saves ${from} to ${to}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  if (remembered) await page.addInitScript((chip) => localStorage.setItem("marketing.spend.chip", chip), remembered);
  await page.goto("/tests/browser/marketing-spend.html?now=2027-01-02T03:00:00Z");
  await page.getByRole("button", { name: /^November escape/ }).locator("visible=true").first().focus(); await page.keyboard.press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "Add spend", exact: true }).focus(); await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Add spend", exact: true });
  await expect(dialog.getByPlaceholder("12,000")).toBeFocused();
  await page.keyboard.type("900"); await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  expect(JSON.parse((await page.locator("body").getAttribute("data-spend"))!)).toMatchObject({ amount: 90000, from, to });
});
