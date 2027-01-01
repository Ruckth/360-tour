import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { expect, test, type Page } from "./fixtures";

test.skip(process.env.E2E_START_ADMIN_IDENTITY !== "1", "Requires the isolated Start integration entry");

const anonymousAdminPaths = [
  "/admin/chats", "/admin/checkout", "/admin/hotel", "/admin/leads",
  "/admin/marketing/access", "/admin/marketing/affiliates", "/admin/marketing/campaigns",
  "/admin/marketing/coupons/anonymous-placeholder", "/admin/marketing/coupons",
  "/admin/marketing/dashboard", "/admin/marketing/links", "/admin/properties/anonymous-placeholder",
  "/admin/properties", "/admin/questions", "/admin/receipt/anonymous-placeholder",
  "/admin/settings", "/admin/staff/calendar",
] as const;

test("admin documents are the empty shell: no admin words, and the route status is kept", async ({ request }) => {
  test.setTimeout(90_000);
  for (const path of anonymousAdminPaths) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(200);
    // One stored copy for everybody (shared-pages.ts), so it must name nobody and hold no words.
    expect(response.headers()["cache-control"], path).toBe("public, max-age=0, must-revalidate");
    expect(response.headers()["set-cookie"], path).toBeUndefined();
    const html = await response.text();
    expect(html, path).not.toContain("Money taken · sale not saved");
    expect(html, path).not.toContain("Owners and managers can sell these, for a rehearsal at the desk.");
  }
});

async function openSignInGate(page: Page, path: string) {
  await setupClerkTestingToken({ page });
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Sign in to work", exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === path);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Email address")).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === path);
}

test("checkout opens on modal sign-in, survives a reload, and closes on sign-out", async ({ page }) => {
  test.setTimeout(90_000);
  try {
    await openSignInGate(page, "/admin/checkout");
    await clerk.signIn({ page, emailAddress: process.env.E2E_CASHIER_EMAIL! });
    await expect(page).toHaveURL((url) => url.pathname === "/admin/checkout");
    await expect(page.getByRole("complementary", { name: "Order", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Frequent", exact: true })).toBeVisible();
    // Clerk's programmatic fixture sets the session without completing the modal's UI.
    await page.evaluate(() => window.Clerk?.closeSignIn());
    // A reload opens the same stored shell, and the browser finds the session again: never "No access" on the way.
    const refused: string[] = [];
    await page.exposeFunction("noteRefusal", () => refused.push("No access"));
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.body?.textContent?.includes("No access")) (window as unknown as { noteRefusal(): void }).noteRefusal();
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await expect(page.getByRole("complementary", { name: "Order", exact: true })).toBeVisible();
    expect(refused).toEqual([]);
    // A cashier's account menu is in the till's bar.
    await page.getByRole("button", { name: "Account menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sign in to work", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Frequent", exact: true })).toHaveCount(0);
  } finally {
    await clerk.signOut({ page }).catch(() => undefined);
  }
});

test("legacy Marketing access redirects to Settings Team after the signed-out gate admits an owner", async ({ page }) => {
  test.setTimeout(90_000);
  try {
    await openSignInGate(page, "/admin/marketing/access");
    await clerk.signIn({ page, emailAddress: process.env.E2E_OWNER_EMAIL! });
    await expect(page).toHaveURL((url) => url.pathname === "/admin/settings" && url.searchParams.get("tab") === "team");
    await expect(page.getByRole("button", { name: "Invite", exact: true })).toBeVisible();
  } finally {
    await clerk.signOut({ page }).catch(() => undefined);
  }
});
