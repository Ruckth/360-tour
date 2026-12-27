import { expect, test } from "./fixtures";

// The final answers of the built server, which decide what Vercel's CDN may keep (src/start-app/shared-pages.ts).
const PAGES = ["/", "/th", "/services", "/experiences", "/terms", "/privacy", "/trip", "/rooms/pool-villa", "/th/rooms/pool-villa"];

test("public pages are the same for every visitor and may be stored; nothing else may", async ({ playwright, baseURL }) => {
  const visitor = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { accept: "text/html", "accept-language": "en" } });
  const returning = await playwright.request.newContext({
    baseURL, extraHTTPHeaders: { accept: "text/html", "accept-language": "en", cookie: "NEXT_LOCALE=en; __session=stale; __client_uat=1" },
  });
  // Load times inside the router's data are the only difference between two answers.
  const page = (html: string) => html.replace(/\bu:\d{13}/g, "u:0");
  for (const path of PAGES) {
    const first = await visitor.get(path, { maxRedirects: 0 });
    const headers = first.headers();
    expect(first.status(), path).toBe(200);
    expect(headers["vercel-cdn-cache-control"], path).toMatch(/^max-age=60, stale-while-revalidate=\d+$/);
    expect(headers["cache-control"], path).toBe("public, max-age=0, must-revalidate");
    expect(headers["set-cookie"], path).toBeUndefined();
    expect(headers["x-shared-answer"], path).toBeUndefined();
    const html = await first.text();
    // Complete in one piece: no empty frame whose content follows later.
    expect(html, path).not.toContain('<template id="B:0">');
    expect(page(await (await returning.get(path, { maxRedirects: 0 })).text()) === page(html), `${path} for a returning visitor`).toBe(true);
  }
  for (const path of ["/?tour=1", "/rooms/no-such-villa", "/booking", "/chat", "/account", "/admin/nowhere", "/admin/today?tab=x", "/trip/no-such-token", "/sign-in"]) {
    const headers = (await visitor.get(path, { maxRedirects: 0 })).headers();
    expect(headers["vercel-cdn-cache-control"], path).toBeUndefined();
    expect(headers["cache-control"] ?? "", path).toContain("no-store");
  }
  // A redirect is never stored.
  const moved = await visitor.get("/admin", { maxRedirects: 0 });
  expect(moved.status()).toBe(307);
  expect(moved.headers()["vercel-cdn-cache-control"]).toBeUndefined();
  expect(moved.headers()["cache-control"]).toBe("no-store");
  await visitor.dispose();
  await returning.dispose();
});

test("the staff shell is one stored page for everybody", async ({ playwright, baseURL }) => {
  const visitor = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { accept: "text/html" } });
  const staff = await playwright.request.newContext({
    baseURL, extraHTTPHeaders: { accept: "text/html", "accept-language": "th", cookie: "NEXT_LOCALE=th; __session=someone; __client_uat=1" },
  });
  const page = (html: string) => html.replace(/\bu:\d{13}/g, "u:0");
  for (const path of ["/admin/today", "/admin/checkout", "/admin/stock/balances", "/admin/customers"]) {
    const first = await visitor.get(path, { maxRedirects: 0 });
    const headers = first.headers();
    expect(first.status(), path).toBe(200);
    expect(headers["vercel-cdn-cache-control"], path).toBe("max-age=60, stale-while-revalidate=604800");
    expect(headers["set-cookie"], path).toBeUndefined();
    const html = await first.text();
    // Also on a server's very first staff page, the one most likely to be kept.
    expect(html, path).not.toContain('<template id="B:0">');
    const second = await staff.get(path, { maxRedirects: 0 });
    expect(second.headers()["set-cookie"], path).toBeUndefined();
    expect(page(await second.text()) === page(html), `${path} for a signed-in person`).toBe(true);
  }
  await visitor.dispose();
  await staff.dispose();
});

test("a page opened by its Thai address remembers Thai", async ({ page, context }) => {
  await page.goto("/th/services");
  await expect.poll(async () => (await context.cookies()).find(({ name }) => name === "NEXT_LOCALE")?.value).toBe("th");
  await page.goto("/");
  await expect(page).toHaveURL(/\/th$/);
});
