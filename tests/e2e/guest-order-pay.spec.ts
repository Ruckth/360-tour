import { expect, test } from "@playwright/test";

const TEST_LINK_TOKEN = "p".repeat(43);

function expectPrivateHeaders(response: { headers(): Record<string, string> } | null, label: string) {
  const headers = response?.headers() ?? {};
  expect(headers["cache-control"], label).toContain("no-store");
  expect(headers["referrer-policy"], label).toBe("no-referrer");
  expect(headers["x-robots-tag"], label).toContain("noindex");
}

test("private /pay/<token> route enforces strict privacy headers, skips Clerk, leaks no token, and fails closed on invalid links across mobile and desktop", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const leaks: string[] = [];

  page.on("request", (request) => {
    const url = new URL(request.url());
    const isEntry = request.isNavigationRequest()
      && request.frame() === page.mainFrame()
      && url.origin === origin
      && url.pathname === `/pay/${TEST_LINK_TOKEN}`;
    if (!isEntry && (request.url().includes(TEST_LINK_TOKEN) || (request.headers().referer ?? "").includes(TEST_LINK_TOKEN))) {
      leaks.push(request.url());
    }
  });

  await page.setViewportSize({ width: 390, height: 844 });
  const response = await page.goto(`/pay/${TEST_LINK_TOKEN}`);
  expect(response?.status()).toBe(200);
  expectPrivateHeaders(response, "/pay/$token document");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");

  // Hydrated fail-closed state: zero enumeration and no analytics consent dialog.
  await expect(page.getByTestId("guest-pay-unavailable")).toBeVisible();
  await expect(page.getByRole("heading", { name: "This payment link no longer works" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Measurement choice" })).toHaveCount(0);

  // Mobile 390px: no horizontal overflow.
  const overflowMobile = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflowMobile).toBe(false);

  // Desktop 1280px: clean centered layout with help links visible.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId("pay-help-links")).toBeVisible();
  const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflowDesktop).toBe(false);

  expect(leaks).toEqual([]);
});

test("localized /th/pay/<token> and edge paths answer privately without Clerk redirect or token in metadata", async ({ request, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const documentHeaders = { accept: "text/html", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };

  for (const [path, expectedStatus, method] of [
    [`/pay/${TEST_LINK_TOKEN}`, 200, "GET"],
    [`/th/pay/${TEST_LINK_TOKEN}`, 200, "GET"],
    [`/th/pay/${TEST_LINK_TOKEN}`, 200, "HEAD"],
    [`/en/pay/${TEST_LINK_TOKEN}`, 307, "GET"],
    [`/pay/${TEST_LINK_TOKEN}%`, 400, "GET"],
  ] as const) {
    const response = await request.fetch(`${origin}${path}`, { method, maxRedirects: 0, headers: documentHeaders });
    expect(response.status(), path).toBe(expectedStatus);
    expectPrivateHeaders(response, path);
    const location = response.headers().location ?? "";
    expect(location, path).not.toMatch(/clerk/i);
    expect(response.headers().link ?? "", path).not.toContain(TEST_LINK_TOKEN);
    if (method === "GET" && expectedStatus === 200) {
      const html = await response.text();
      for (const tag of html.match(/<(meta|link)\b[^>]*>/g) ?? []) {
        expect(tag, path).not.toContain(TEST_LINK_TOKEN);
      }
    }
  }
});
