// The admin sidebar always lands where staff click (output/navigation/navigation-expectations.html,
// NAV-1 to NAV-3 and NAV-14). A page still on screen while the next one loads must never pull the
// router back: Chats, with a waiting chat to auto-select, is where that used to happen.
import type { Page } from "@playwright/test";
import { api } from "../../convex/_generated/api";
import { chooseBranchIfPrompted } from "../support/choose-branch.mjs";
import { localBackend, signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

/** Every sidebar section an owner sees, with the page its link opens. */
const PAGES = [
  { label: "Today", path: "/admin/today" },
  { label: "Chats", path: "/admin/chats" },
  { label: "Hotel bookings", path: "/admin/hotel" },
  { label: "Staff bookings", path: "/admin/staff/calendar" },
  { label: "Checkout", path: "/admin/checkout" },
  { label: "Customers", path: "/admin/customers" },
  { label: "Stock", path: "/admin/stock/balances" },
  { label: "Business facts", path: "/admin/questions" },
  { label: "Properties", path: "/admin/properties" },
  { label: "Leads", path: "/admin/leads" },
  { label: "Marketing", path: "/admin/marketing/dashboard" },
  { label: "Settings", path: "/admin/settings" },
] as const;
type AdminPage = (typeof PAGES)[number];
const CHATS = PAGES[1];
const byLabel = (label: AdminPage["label"]) => PAGES.find((page) => page.label === label)!;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The sidebar link (Chats carries its waiting count in its name). */
const sidebarLink = (page: Page, { label }: AdminPage) =>
  page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: new RegExp(`^${escape(label)}\\b`) });

/** The page opened, rendered and stayed: no late write from the page left behind pulls the router back. */
async function expectLanded(page: Page, target: AdminPage) {
  const heading = page.locator("header[data-admin-chrome] h1");
  const onPage = (url: URL) => url.pathname === target.path;
  await expect(page).toHaveURL(onPage);
  await expect(heading).toHaveText(new RegExp(`^${escape(target.label)}`));
  // The title follows the page that rendered, not the one the router is heading to.
  await expect(page).toHaveTitle(new RegExp(`${escape(target.label)} · Admin$`));
  await expect(page.locator("main[aria-busy]")).toHaveCount(0);
  // Long enough for a debounce, a query result or an auto-selected chat to try writing the URL.
  await page.waitForTimeout(400);
  await expect(page).toHaveURL(onPage);
  await expect(heading).toHaveText(new RegExp(`^${escape(target.label)}`));
}

async function open(page: Page, target: AdminPage) {
  await sidebarLink(page, target).click();
  await expectLanded(page, target);
}

test("@smoke every sidebar click lands and stays, from Chats with a waiting chat too", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const owner = await signedInBackend(page);
  // A waiting chat (AI paused, so it stays waiting), which desktop Chats selects on arrival.
  const guest = localBackend();
  const credentials = await guest.mutation(api.messaging.chat.createSession, {
    channel: "web",
    visitorId: `e2e:navigation-matrix:${crypto.randomUUID()}`,
  });
  try {
    await owner.mutation(api.messaging.adminChat.setAiPaused, { sessionId: credentials.sessionId, paused: true });
    await guest.mutation(api.messaging.chat.sendMessage, {
      ...credentials,
      content: "Navigation matrix: is the pool heated?",
      clientMessageId: crypto.randomUUID(),
    });

    // Choose the working branch once, so branch pages render rather than ask.
    await page.goto("/admin/stock/balances");
    await chooseBranchIfPrompted(page, page.getByRole("heading", { name: "Balances", exact: true }));

    await test.step("NAV-2: Chats selects the waiting chat, and Hotel bookings still opens", async () => {
      await page.goto(CHATS.path);
      await expect(page).toHaveURL(/\/admin\/chats\?(.+&)?session=/);
      await open(page, byLabel("Hotel bookings"));
    });

    await test.step("NAV-1: Chats to every page and back, so each page is left and reached by the sidebar", async () => {
      await open(page, CHATS);
      for (const target of PAGES) {
        if (target === CHATS) continue;
        await open(page, target);
        await open(page, CHATS);
      }
    });

    await test.step("NAV-3: of two quick clicks, the last one wins", async () => {
      await sidebarLink(page, byLabel("Hotel bookings")).click();
      await sidebarLink(page, byLabel("Leads")).click();
      await expectLanded(page, byLabel("Leads"));
    });

    await test.step("NAV-14: a dirty draft asks once; Keep editing keeps it, Discard lands once", async () => {
      await open(page, byLabel("Settings"));
      const name = page.locator("#settings-business-businessName");
      const draft = `${await name.inputValue()} (unsaved)`;
      await name.fill(draft);
      const question = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });

      await sidebarLink(page, byLabel("Leads")).click();
      await expect(question).toBeVisible();
      await question.getByRole("button", { name: "Keep editing" }).click();
      await expect(question).toHaveCount(0);
      await expect(page).toHaveURL((url) => url.pathname === "/admin/settings");
      await expect(name).toHaveValue(draft);

      await sidebarLink(page, byLabel("Leads")).click();
      await question.getByRole("button", { name: "Discard", exact: true }).click();
      await expectLanded(page, byLabel("Leads"));
      await expect(question).toHaveCount(0);
    });
  } finally {
    // Leave no waiting chat behind for other specs.
    await owner.mutation(api.messaging.adminChat.setSessionStatus, { sessionId: credentials.sessionId, status: "resolved" });
  }
});
