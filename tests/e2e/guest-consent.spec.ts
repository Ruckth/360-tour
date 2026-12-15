import { expect, test } from "@playwright/test";

const SECRET = "e2e-secret-link-token";

function expectPrivate(response: { headers(): Record<string, string> } | null, label: string) {
  const headers = response?.headers() ?? {};
  expect(headers["cache-control"], label).toContain("no-store");
  expect(headers["referrer-policy"], label).toBe("no-referrer");
  expect(headers["x-robots-tag"], label).toContain("noindex");
}

test("an old booking pay link is private, never asks for measurement and sends its token nowhere", async ({ page, baseURL }) => {
  const leaks: string[] = [];
  const origin = new URL(baseURL!).origin;
  // Only the page's own document may carry the token: any other request, or a redirect elsewhere
  // (Clerk's handshake would carry the URL), is a leak.
  page.on("request", (request) => {
    const url = new URL(request.url());
    const entry = request.isNavigationRequest() && request.frame() === page.mainFrame() && url.origin === origin && url.pathname === "/booking/pay";
    if (!entry && (request.url().includes(SECRET) || (request.headers().referer ?? "").includes(SECRET))) leaks.push(request.url());
  });
  const response = await page.goto(`/booking/pay?bookingId=missing&token=${SECRET}`);
  expect(response?.status()).toBe(200);
  expectPrivate(response, "document");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  // The page has hydrated and asked Convex about the link.
  await expect(page.getByText(/Unable to verify this booking\.|Booking not found\./)).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Measurement choice" })).toHaveCount(0);
  expect(leaks).toEqual([]);
});

test("every answer for a secret link is private, including Start's own redirects, errors and 404s, and none goes through Clerk", async ({ request, baseURL }) => {
  // Asked as a browser loads a page, which is when Clerk's server check would redirect through Clerk.
  const document = { accept: "text/html", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
  const origin = new URL(baseURL!).origin;
  for (const [path, status, method] of [
    [`/booking/success?bookingId=missing&token=${SECRET}`, 200, "GET"],
    [`/th/booking/pay?bookingId=missing&token=${SECRET}`, 200, "HEAD"],
    [`/en/booking/pay?bookingId=missing&token=${SECRET}`, 307, "GET"],
    [`/booking/pay//?bookingId=missing&token=${SECRET}`, 307, "GET"], // the pay route, canonicalized here
    [`//booking/pay?token=${SECRET}`, 308, "GET"],
    [`/trip/${SECRET}%`, 400, "GET"],
    [`/%74rip/${SECRET}%`, 400, "GET"],
    [`/th/trip/${SECRET}`, 200, "GET"], // My trip (W2a-1): the page answers, and says the link does not work
    [`/th/receipt/${SECRET}`, 200, "GET"], // Receipt on phone: the page answers, and says the link does not work
    [`/th/gift/${SECRET}`, 404, "GET"], // no route yet: the private not-found page
    [`/admin/booking/pay?token=${SECRET}`, 404, "GET"], // the staff splat would answer: a bare 404
    [`/booking%2Fpay?token=${SECRET}`, 404, "GET"],
  ] as const) {
    // A leading "//" is a path here, not a protocol-relative URL.
    const response = await request.fetch(`${origin}${path}`, { method, maxRedirects: 0, headers: document });
    expect(response.status(), path).toBe(status);
    expectPrivate(response, path);
    const location = response.headers().location ?? "";
    expect(location, path).not.toMatch(/clerk/i);
    if (location) expect(new URL(location, origin).origin, path).toBe(origin);
    expect(response.headers().link ?? "", path).not.toContain(SECRET);
    if (method === "GET" && status === 200) {
      const html = await response.text();
      // Generic social tags only: the token is in no meta or link tag.
      for (const tag of html.match(/<(meta|link)\b[^>]*>/g) ?? []) expect(tag, path).not.toContain(SECRET);
    }
  }

  // An older chat link that returns to a secret page loads the chat again without it, before Clerk.
  const chat = await request.fetch(`${origin}/th/chat?returnTo=${encodeURIComponent(`/booking/pay?bookingId=missing&token=${SECRET}`)}&property=pool-villa`,
    { maxRedirects: 0, headers: document });
  expect(chat.status()).toBe(307);
  expectPrivate(chat, "legacy chat link");
  expect(chat.headers().location).toBe("/th/chat?property=pool-villa");

  const publicPage = await request.get("/booking", { maxRedirects: 0 });
  expect(publicPage.headers()["x-robots-tag"] ?? "").not.toContain("noindex");
  expect(publicPage.headers()["referrer-policy"]).toBeUndefined();
  expect(publicPage.headers().link).toContain('hreflang="th"');
});

for (const choice of ["ไม่ ขอบคุณ", "อนุญาต"]) {
  test(`short Thai room keeps consent and booking visible and hands focus over after ${choice}`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/th/rooms/pool-villa");

    const banner = page.getByRole("dialog", { name: "ตัวเลือกการวัดผล" });
    const booking = page.locator('a[href="/th/booking?unit=pool-villa"]').filter({ visible: true }).last();
    await expect(banner).toBeVisible();
    await expect(booking).toBeVisible();
    await expect.poll(async () => {
      const bounds = await banner.boundingBox();
      const bar = await booking.boundingBox();
      return Boolean(bounds && bar && bounds.y + bounds.height <= bar.y);
    }).toBe(true);

    const decision = banner.getByRole("button", { name: choice, exact: true });
    await decision.focus();
    await page.keyboard.press("Enter");
    await expect(banner).toBeHidden();
    await expect(booking).toBeFocused();
    await expect(booking).toBeInViewport();
  });
}
