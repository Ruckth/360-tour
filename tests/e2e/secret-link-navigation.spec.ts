import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures";
import { localBackendAs, signedInBackend } from "./backend";
import { api } from "../../convex/_generated/api";
import en from "../../messages/en.json" with { type: "json" };
import th from "../../messages/th.json" with { type: "json" };

/*
 * Secret-link pages (shop plan W13a-1): every outbound request is inspected in full (URL, all headers,
 * body). Only the page's own document request may carry its token; no prefetch, loader, server
 * function, Clerk or analytics request may, and neither may any Referer.
 */

type Seen = { url: string; headers: string; body: string; entry: boolean };

/** A URL or body with its percent-escapes undone (twice), so an encoded token is found too. */
function decodedText(text: string) {
  let value = text;
  for (let i = 0; i < 2; i++) {
    try {
      value = decodeURIComponent(value.replace(/\+/g, " "));
    } catch {
      break;
    }
  }
  return value;
}

/**
 * Records every request. Only a main-frame document request to this app's own origin, for one of
 * `entryPaths`, is the entry: its URL may carry the token, its headers and body may not.
 */
function recordRequests(page: Page, appOrigin: string, entryPaths: string[]) {
  const pending: Promise<Seen>[] = [];
  const abortWaiters = new Map<Request, () => void>();
  const abort = (request: Request) => {
    const settle = abortWaiters.get(request);
    if (!settle) return;
    abortWaiters.delete(request);
    settle();
  };
  page.on("requestfailed", abort);
  page.on("close", () => {
    for (const settle of abortWaiters.values()) settle();
    abortWaiters.clear();
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    const entry = request.isNavigationRequest() && request.frame() === page.mainFrame() &&
      url.origin === appOrigin && entryPaths.includes(url.pathname);
    // Snapshot initial headers/body synchronously so aborted requests stay inspectable.
    const fallbackHeaders = request.headers();
    const body = request.postData() ?? "";
    const headersPromise = new Promise<Record<string, string>>((resolve) => {
      let settled = false;
      const finish = (headers: Record<string, string>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        abortWaiters.delete(request);
        resolve(headers);
      };
      // Full-document navigations abort in-flight subresource requests before CDP sends extra
      // headers, causing request.allHeaders() to hang until test timeout.
      const timer = setTimeout(() => finish(fallbackHeaders), 5_000);
      abortWaiters.set(request, () => finish(fallbackHeaders));
      void request.allHeaders().then(
        (headers) => finish(headers),
        () => finish(fallbackHeaders),
      );
    });
    pending.push(headersPromise.then((headers) => ({
      url: request.url(), headers: JSON.stringify(headers), body, entry,
    })));
  });
  return {
    all: () => Promise.all(pending),
    /** Requests carrying the token anywhere (encoded too) except the entry document's own URL. */
    async leaks(token: string) {
      return (await Promise.all(pending))
        .filter(({ url, headers, body, entry }) => {
          const text = entry ? headers + body : url + headers + body;
          return text.includes(token) || decodedText(text).includes(token);
        })
        .map(({ url }) => url);
    },
  };
}

/** Clerk's frontend API: the browser SDK's own requests (environment, client, session tokens). */
const isClerkRequest = (url: string) => /^\/v1\/(client|environment)\b/.test(new URL(url).pathname);

/** True when the page shown is a fresh document for this path, not a client-side navigation. */
const loadedAsDocument = (page: Page, pathname: string) =>
  page.evaluate((path) => new URL((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).name).pathname === path, pathname);

function isoDaysFromNow(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

test("booking to pay to confirmation and back are separate documents, with no prefetch and the token nowhere else", async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  const offset = 75 + 3 * testInfo.retry;
  await page.goto(`/booking?checkin=${isoDaysFromNow(offset)}&nights=2&adults=2&children=0&unit=garden-suite`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Full name").fill("Secret Link Guest");
  await page.getByLabel("Email").fill("secret-link@example.com");
  await page.getByLabel("Phone / WhatsApp").fill("+66 77 111 333");
  // A guest must accept the booking terms before Continue to Pay is enabled.
  await page.locator("#booking-terms-agree").check();
  const requests = recordRequests(page, new URL(baseURL!).origin, ["/booking/pay", "/booking/success"]);
  await page.getByRole("button", { name: "Continue to Pay" }).click();

  await page.waitForURL(/\/booking\/pay\?bookingId=[a-z0-9]+&token=/);
  const token = new URL(page.url()).searchParams.get("token")!;
  const bookingId = new URL(page.url()).searchParams.get("bookingId")!;
  await expect(page.getByRole("heading", { name: "Confirm payment" })).toBeVisible();
  expect(await loadedAsDocument(page, "/booking/pay")).toBe(true);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  // The confirmation page is never prefetched from the pay page.
  expect((await requests.all()).filter(({ url }) => url.includes("/booking/success"))).toEqual([]);

  const adminOwner = localBackendAs("OWNER");
  if (adminOwner) {
    const stored = (await adminOwner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
    await adminOwner.mutation(api.bookings.commands.recordPayment.recordPayment, {
      bookingId: stored._id, expectedRevision: stored.revision, expectedAmount: stored.owed,
      method: "cash", idempotencyKey: `e2e-secret-link-${crypto.randomUUID()}`, notifyGuest: false,
    });
  } else {
    const ownerContext = await browser.newContext();
    try {
      const owner = await signedInBackend(await ownerContext.newPage());
      const stored = (await owner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
      await owner.mutation(api.bookings.commands.recordPayment.recordPayment, {
        bookingId: stored._id, expectedRevision: stored.revision, expectedAmount: stored.owed,
        method: "cash", idempotencyKey: `e2e-secret-link-${crypto.randomUUID()}`, notifyGuest: false,
      });
    } finally {
      await ownerContext.close();
    }
  }

  await page.reload();
  await page.getByRole("link", { name: "View confirmation" }).click();
  await page.waitForURL(/\/booking\/success\?bookingId=/);
  await expect(page.getByText("Booking confirmed")).toBeVisible();
  expect(await loadedAsDocument(page, "/booking/success")).toBe(true);

  // Back to a public page from the site header: a fresh document again.
  await page.locator('header a[href="/"]').first().click();
  await page.waitForURL((url) => url.pathname === "/");
  expect(await loadedAsDocument(page, "/")).toBe(true);
  await expect(page.locator('meta[name="referrer"]')).toHaveCount(0);

  expect(await requests.leaks(token)).toEqual([]);
});

test.describe("fresh browser secret-link transitions", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("Clerk never receives a secret link, fresh, signed in or with a stale session, and still guards staff pages and their server functions", async ({ page, baseURL, request }) => {
  test.setTimeout(150_000);
  const origin = new URL(baseURL!).origin;
  const token = "e2e-clerk-secret-link-token";
  // Each pay page shows its own language's answer for an unknown booking.
  const unknownBooking = (messages: typeof en) => [messages.Booking.unableToVerify, messages.Booking.bookingNotFound];
  const documents = [
    { path: `/booking/pay?bookingId=missing&token=${token}`, status: 200, texts: unknownBooking(en) },
    { path: `/th/booking/pay?bookingId=missing&token=${token}`, status: 200, texts: unknownBooking(th) },
    // My trip (W2a-1): an unknown link gets the one answer for every link that does not work.
    { path: `/th/trip/${token}`, status: 200, texts: [th.Trip.unavailableTitle] },
    // Receipt on phone: an unknown link gets the one answer for every link that does not work.
    { path: `/th/receipt/${token}`, status: 200, texts: [th.GuestReceipt.unavailableTitle] },
    // Not a route yet: the private not-found page, still with Clerk's browser SDK on it.
    { path: `/th/gift/${token}`, status: 404, texts: ["404"] },
  ];
  const requests = recordRequests(page, origin, ["/booking/pay", "/th/booking/pay", `/th/trip/${token}`, `/th/receipt/${token}`, `/th/gift/${token}`]);
  const sessionCookies = async () => {
    const cookies = await page.context().cookies(origin);
    return {
      session: cookies.some(({ name }) => /^__session/.test(name)),
      clientSignedIn: cookies.some(({ name, value }) => /^__client_uat/.test(name) && value !== "0" && value !== ""),
    };
  };
  const openSecretLinks = async () => {
    for (const { path, status, texts } of documents) {
      // The Thai page remembers Thai (NEXT_LOCALE), which would send the next English link through a
      // locale redirect. Forget it, so any redirect left could only be Clerk's.
      await page.context().clearCookies({ name: "NEXT_LOCALE" });
      // The browser SDK must really run on the page and talk to Clerk, or the leak check proves nothing.
      const clerkCalled = page.waitForRequest((sent) => isClerkRequest(sent.url()), { timeout: 30_000 });
      const response = await page.goto(path);
      // Answered by this app directly: no handshake redirect through Clerk.
      expect(response?.status(), path).toBe(status);
      expect(response?.request().redirectedFrom(), path).toBeNull();
      expect(response?.headers()["referrer-policy"], path).toBe("no-referrer");
      await clerkCalled;
      await page.waitForFunction(() => window.Clerk?.loaded === true, undefined, { timeout: 30_000 });
      await expect(page.getByText(new RegExp(texts.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"))).first(), path).toBeVisible();
    }
  };

  // Fresh browser: no Clerk cookies at all, and the staff gate shows signed out.
  expect(await sessionCookies()).toEqual({ session: false, clientSignedIn: false });
  await openSecretLinks();
  await setupClerkTestingToken({ page });
  await page.goto("/admin/checkout");
  await expect(page.getByRole("heading", { name: "Admin", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();

  // Signed in: the staff layout's commerce server function answers for this session.
  await clerk.signIn({ page, emailAddress: process.env.E2E_OWNER_EMAIL! });
  const [commerce] = await Promise.all([
    page.waitForResponse(async (response) =>
      new URL(response.url()).pathname.startsWith("/_serverFn") &&
      (await response.text().catch(() => "")).includes("Money taken · sale not saved")),
    page.goto("/admin"),
  ]);
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  expect(await sessionCookies()).toEqual({ session: true, clientSignedIn: true });
  await openSecretLinks();

  // Stale: the client cookie says signed in but the short-lived session token is gone.
  await page.context().clearCookies({ name: /^__session/ });
  expect(await sessionCookies()).toEqual({ session: false, clientSignedIn: true });
  await openSecretLinks();

  // Staff pages still go through Clerk and stay signed in.
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/today$/);
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();

  // The same server function call: answered for the staff session, refused to a signed-out caller.
  const call = commerce.request();
  const headers = Object.fromEntries(Object.entries(await call.allHeaders())
    .filter(([name]) => !name.startsWith(":") && !["cookie", "content-length", "host"].includes(name)));
  const replay = { method: call.method(), headers, data: call.postData() ?? undefined, maxRedirects: 0 };
  expect(await (await page.request.fetch(call.url(), replay)).text()).toContain("Money taken · sale not saved");
  const anonymous = await request.fetch(call.url(), replay);
  expect(await anonymous.text()).not.toContain("Money taken · sale not saved");

  expect(await requests.leaks(token)).toEqual([]);
  });
});
