import { expect, test } from "./fixtures";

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
