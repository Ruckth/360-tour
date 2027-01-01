import { expect, test, type Page } from "@playwright/test";

/* Merging two customers (336): both people side by side, what moves, what stays, on the app's own functions and a test database. */
const at = (path: string) => `/tests/browser/customer-visit.html?switches=off&as=owner&path=${encodeURIComponent(path)}`;

async function review(page: Page, text = "100%") {
  await page.goto(at("/admin/customers/nicha?tab=details"));
  await page.getByRole("button", { name: "More customer actions" }).first().click({ timeout: 60_000 });
  await page.getByRole("menuitem", { name: "Merge into another profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Merge into another profile" });
  await dialog.getByLabel("Find customer to keep").fill("");
  await dialog.getByRole("button", { name: /^Tom Becker/ }).click();
  await expect(dialog.getByRole("region", { name: "Kept" })).toBeVisible();
  await page.addStyleTag({ content: `html { font-size: ${text} !important }` });
  return { dialog, kept: dialog.getByRole("region", { name: "Kept", exact: true }), archived: dialog.getByRole("region", { name: "Archived", exact: true }) };
}

for (const width of [390, 1280]) {
  test(`both people, a swap and a real merge at ${width} px`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const { dialog, kept, archived } = await review(page);
    await expect(kept).toContainText("Tom Becker");
    await expect(archived).toContainText("Nicha Sutham");
    // Side by side, the one to keep on the right, and the whole of it with its button on one screen.
    const [left, right] = [(await archived.boundingBox())!, (await kept.boundingBox())!];
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
    expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);
    const submit = dialog.getByRole("button", { name: "Merge into kept customer" });
    await expect(submit).toBeInViewport();
    await expect(submit).toBeDisabled();
    await page.screenshot({ path: info.outputPath(`merge-${width}.png`) });

    await dialog.getByRole("button", { name: "Keep the other profile instead" }).click();
    await expect(kept).toContainText("Nicha Sutham");
    await expect(archived).toContainText("Tom Becker");
    await dialog.getByLabel("Why are these the same customer?").fill("Same passport");
    await submit.click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expect(page.getByText("Merge started.")).toBeVisible();
    // The open customer was kept: no notice here, and the other one says where its records went.
    await expect(page.getByText(/This profile was merged/)).toHaveCount(0);
    await page.evaluate(() => {
      const fixture = (window as unknown as { visitFixture: { customers: Record<string, string>; as: (person: string, href: string) => void } }).visitFixture;
      fixture.as("owner", `/admin/customers/${fixture.customers.tom}`);
    });
    await expect(page.getByText("This profile was merged into another customer. Its details and history stay here.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/^Merge completed/)).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("the merge review with text at 200% on a phone: one above the other, nothing cut off", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { dialog, kept, archived } = await review(page, "200%");
  await page.waitForTimeout(300);
  const [from, to] = [(await archived.boundingBox())!, (await kept.boundingBox())!];
  expect(from.y + from.height).toBeLessThanOrEqual(to.y);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  for (const name of ["Choose another profile", "Keep the other profile instead", "Merge into kept customer"]) {
    const box = (await dialog.getByRole("button", { name }).boundingBox())!;
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(390);
  }
  await page.screenshot({ path: info.outputPath("merge-200.png") });
});
