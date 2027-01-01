import { expect, test, type Page } from "@playwright/test";

/* The villas side by side (villa-strip-fixture.tsx): every row in line, whatever one villa lacks or however long its name. */
const shots = process.env.STRIP_SHOTS;
const open = async (page: Page, query = "") => {
  await page.goto(`/tests/browser/villa-strip.html${query}`);
  await expect(page.getByRole("list", { name: "Villas" })).toBeVisible();
};
/** The top of the element of each villa that holds these words. */
const tops = (page: Page, words: RegExp) => page.getByRole("listitem").evaluateAll((all, source) => all.flatMap((one) => {
  const found = [...one.querySelectorAll("span")].filter((span) => new RegExp(source).test(span.textContent ?? "")).at(-1);
  return found ? [Math.round(found.getBoundingClientRect().top)] : [];
}), words.source);

for (const width of [390, 1280]) for (const pick of ["", "&pick"]) test(`each fact stands in one line across the villas at ${width}px${pick ? ", as a choice" : ""}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await open(page, `?nights=3${pick}`);
  for (const [fact, villas] of [[/^\d+ guests$/, 3], [/^\d bed$/, 2], [/^\d+ m²$/, 2], [/^3-night total$/, 3]] as const) {
    const lines = await tops(page, fact);
    expect(lines, String(fact)).toHaveLength(villas);
    expect(Math.max(...lines) - Math.min(...lines), String(fact)).toBeLessThanOrEqual(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (shots) await page.screenshot({ path: `${shots}/strip-3${pick ? "-pick" : ""}-${width}.png` });
});

for (const count of [1, 2, 4, 6]) test(`${count} villas at 390 and 1280 px`, async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page, `?n=${count}`);
    await expect(page.getByRole("listitem")).toHaveCount(count);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    // More than fit: the next one shows at the edge, so a guest sees that the row goes on.
    if (count > 3 && width === 390) expect(await page.getByRole("listitem").nth(3).evaluate((one) => one.getBoundingClientRect().left)).toBeLessThan(width - 44);
    if (shots) await page.screenshot({ path: `${shots}/strip-${count}-${width}.png` });
  }
});

test("a pool table is no pool", async ({ page }) => {
  await open(page, "?n=4");
  await expect(page.getByText("Private Pool")).toBeVisible();
  await expect(page.getByText(/Pool table|Whirlpool/)).toHaveCount(0);
});

test("a villa is opened by its photo or name, or chosen by touching anything in its column; a taken one can't be", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.getByRole("link", { name: /Loft/ })).toHaveAttribute("href", "/rooms/c");
  await open(page, "?pick&taken");
  const loft = page.getByRole("button", { name: /Loft/ });
  await loft.getByText("200 m²").click();
  await expect(loft).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /Mossbell/ })).toBeDisabled();
});
