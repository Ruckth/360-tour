import { expect, test } from "./fixtures";
import { signedInBackend } from "./backend";
import { clerk } from "@clerk/testing/playwright";

test("production does not render checkout design routes, even for an owner", async ({
  page,
}) => {
  await signedInBackend(page);
  try {
    for (const path of ["/dev/checkout-preview", "/admin/checkout/preview"]) {
      await page.goto(path);
      // Next streams admin layouts with status 200; the notFound boundary must still render.
      await expect(
        page.getByRole("heading", { name: "404", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("This page could not be found."),
      ).toBeVisible();
      await expect(
        page.getByRole("combobox", { name: "Design state" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("complementary", { name: "Order", exact: true }),
      ).toHaveCount(0);
    }
  } finally {
    await clerk.signOut({ page });
  }
});

test("Start publishes crawlable guest URLs and keeps payment links out of the sitemap", async ({ request }) => {
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(robots.headers()["content-type"]).toContain("text/plain");
  const rules = await robots.text();
  expect(rules).toContain("Disallow: /booking/pay");
  expect(rules).toContain("Disallow: /admin");
  expect(rules).toMatch(/^Sitemap: https?:\/\/.+\/sitemap\.xml$/m);

  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()["content-type"]).toContain("application/xml");
  const xml = await sitemap.text();
  expect(xml).toMatch(/<loc>https?:\/\/[^<]+\/th\/booking<\/loc>/);
  expect(xml).not.toMatch(/<loc>[^<]*\/(admin|booking\/pay|booking\/success)\b/);
});
