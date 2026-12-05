// The admin sidebar always lands where staff click (output/navigation/navigation-expectations.html,
// NAV-1 to NAV-3 and NAV-14). A page still on screen while the next one loads must never pull the
// router back: Chats, with a waiting chat to auto-select, is where that used to happen. To make that
// window real, a destination's route code is held back until the test releases it.
import type { Page } from "@playwright/test";
import { api } from "../../convex/_generated/api";
import { branchStorageKeys } from "../../src/components/admin/branch/branch-selection";
import { chooseBranchIfPrompted } from "../support/choose-branch.mjs";
import { localBackend, signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

/**
 * An admin page: `label` names it in the header, `title` ends its tab title (if not `label`), and
 * `chunk` is its route's code (`assets/<chunk>-<hash>.js`).
 */
type AdminPage = { label: string; path: string; chunk: string; title?: string };

/** Every sidebar section an owner sees, with the page its link opens. */
const PAGES = [
  { label: "Today", path: "/admin/today", chunk: "admin.today" },
  { label: "Chats", path: "/admin/chats", chunk: "admin.chats" },
  { label: "Hotel bookings", path: "/admin/hotel", chunk: "admin.hotel" },
  { label: "Staff bookings", path: "/admin/staff/calendar", chunk: "admin.staff.$tab" },
  { label: "Checkout", path: "/admin/checkout", chunk: "admin.checkout.index" },
  { label: "Customers", path: "/admin/customers", chunk: "admin.customers.index" },
  { label: "Stock", title: "Balances · Stock", path: "/admin/stock/balances", chunk: "admin.stock.balances" },
  { label: "Business facts", path: "/admin/questions", chunk: "admin.questions" },
  { label: "Properties", path: "/admin/properties", chunk: "admin.properties.index" },
  { label: "Leads", path: "/admin/leads", chunk: "admin.leads" },
  { label: "Marketing", path: "/admin/marketing/dashboard", chunk: "admin.marketing.dashboard" },
  { label: "Settings", path: "/admin/settings", chunk: "admin.settings" },
] as const satisfies readonly AdminPage[];
type Label = (typeof PAGES)[number]["label"];
const byLabel = (label: Label): AdminPage => PAGES.find((page) => page.label === label)!;
const CHATS = byLabel("Chats");
/** Stock's purchasing page, under Stock in the sidebar while a Stock page is open. */
const PURCHASING: AdminPage = { label: "Stock", title: "Purchasing · Stock", path: "/admin/stock/purchasing", chunk: "admin.stock.purchasing.index" };
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The sidebar link to the page, by address: names overlap ("Checkout rules" under Settings). A section's
 * own link comes before a sub-page link to the same address (Stock, then its Balances).
 */
const sidebarLink = (page: Page, { path }: AdminPage) =>
  page.getByRole("navigation", { name: "Admin sections" }).locator(`a[href="${path}"]`).first();
const heading = (page: Page) => page.locator("header[data-admin-chrome] h1");
/** The tab title names the page that rendered, never the one the router is heading to (the header does). */
const titleOf = ({ label, title = label }: AdminPage) => new RegExp(`${escape(title)} · Admin$`);

/** The page opened and rendered: its URL, heading and tab title, and nothing is loading any more. */
async function expectLanded(page: Page, target: AdminPage) {
  await expect(page).toHaveURL((url) => url.pathname === target.path);
  await expect(heading(page)).toHaveText(new RegExp(`^${escape(target.label)}`));
  await expect(page).toHaveTitle(titleOf(target));
  await expect(page.locator("main[aria-busy]")).toHaveCount(0);
}

async function open(page: Page, target: AdminPage) {
  await sidebarLink(page, target).click();
  await expectLanded(page, target);
}

type Held = { page: AdminPage; requested: () => boolean; release: () => void; url: RegExp };
/**
 * Holds a page's route code until `release`, so a navigation to it stays pending while the page it
 * leaves is still on screen. Set up before the document loads, so no preload has fetched it yet.
 */
async function hold(page: Page, target: AdminPage): Promise<Held> {
  const url = new RegExp(`/assets/${escape(target.chunk)}-[\\w-]+\\.js$`);
  let requested = false;
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(url, async (route) => {
    requested = true;
    await released;
    await route.continue();
  });
  return { page: target, requested: () => requested, release, url };
}

/**
 * The router is on its way to `held` (the address bar and the header already say so) and `source` is
 * still on screen: the page left behind has rendered and run its effects against the pending URL
 * without pulling it back.
 */
async function expectHeldOn(page: Page, source: AdminPage, held: Held) {
  await expect.poll(held.requested, { message: `${held.page.label}'s route code is held` }).toBe(true);
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(1);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page).toHaveURL((url) => url.pathname === held.page.path);
  await expect(page).toHaveTitle(titleOf(source));
}

/**
 * Works in Koh Samui with a stock role, so Stock balances shows its search. These are the roles
 * stock-workflows.spec.ts gives the same owner and also leaves in place; they are written only when
 * missing, and if that spec writes them first, the stale-revision error is moot.
 */
async function workInKohSamuiStock(page: Page, owner: Awaited<ReturnType<typeof signedInBackend>>) {
  const stock = api.commerce.stock;
  const branch = (await owner.query(api.branches.branches.list)).find((candidate) => candidate.key === "koh-samui");
  if (!branch) throw new Error("The integration seed must provide the Koh Samui branch.");
  const branchId = branch._id;
  const { email } = await owner.query(api.auth.staffAccess.myAccess);
  if (!email) throw new Error("The integration owner must be signed in.");
  if (!(await owner.query(stock.access, { branchId })).read) {
    const grant = (await owner.query(stock.listGrants, { branchId, email, paginationOpts: { cursor: null, numItems: 25 } })).page.find((row) => row.email === email);
    if (!grant) throw new Error("The integration owner must have a staff grant.");
    await owner.mutation(stock.setGrant, {
      branchId, staffGrantId: grant.staffGrantId, expectedRevision: grant.stockGrant?.revision ?? 0,
      roles: { requester: true, approver: true, buyer: true, receiver: true, lead: true },
    }).catch(async (error: unknown) => {
      if (!(await owner.query(stock.access, { branchId })).read) throw error;
    });
  }
  await page.evaluate(({ key, branchId }) => sessionStorage.setItem(key, branchId), { key: branchStorageKeys(email).session, branchId });
}

/** Clicks `held`'s link, checks the pending window, then lets it load and land. */
async function openHeld(page: Page, source: AdminPage, held: Held, whilePending?: () => Promise<void>) {
  await sidebarLink(page, held.page).click();
  await expectHeldOn(page, source, held);
  await whilePending?.();
  held.release();
  await expectLanded(page, held.page);
}

test("@smoke every sidebar click lands, also while the page it leaves keeps running, Chats with a waiting chat included", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const owner = await signedInBackend(page);
  // A waiting chat (AI paused, so it stays waiting), which desktop Chats selects on arrival.
  const guest = localBackend();
  const credentials = await guest.mutation(api.messaging.chat.createSession, {
    channel: "web",
    visitorId: `e2e:navigation-matrix:${crypto.randomUUID()}`,
  });
  /** Chats still shows the seeded chat, selected. */
  const seededChatOpen = async () => {
    await expect(page).toHaveTitle(/^Chats · Admin$/);
    await expect(page.locator(`[data-session-id="${credentials.sessionId}"] button[aria-current="true"]`)).toBeVisible();
  };
  try {
    await owner.mutation(api.messaging.adminChat.setAiPaused, { sessionId: credentials.sessionId, paused: true });
    await guest.mutation(api.messaging.chat.sendMessage, {
      ...credentials,
      content: "Navigation matrix: is the pool heated?",
      clientMessageId: crypto.randomUUID(),
    });

    // Work in one branch, so branch pages render rather than ask, with Stock balances' search on screen.
    await workInKohSamuiStock(page, owner);
    await page.goto("/admin/stock/balances");
    await chooseBranchIfPrompted(page, page.getByRole("heading", { name: "Balances", exact: true }));

    await test.step("NAV-2: Chats selects the waiting chat, and Hotel bookings still opens while Chats waits for it", async () => {
      const hotel = await hold(page, byLabel("Hotel bookings"));
      await page.goto(CHATS.path);
      await expect(page).toHaveURL((url) => url.searchParams.get("session") === credentials.sessionId);
      await openHeld(page, CHATS, hotel, seededChatOpen);
    });

    await test.step("NAV-1: Chats to every page and back, so each page is left and reached by the sidebar", async () => {
      await open(page, CHATS);
      for (const target of PAGES) {
        if (target === CHATS) continue;
        await open(page, target);
        await open(page, CHATS);
      }
    });

    await test.step("NAV-3: of two quick clicks from Chats, the last one wins, even when the first loads later", async () => {
      const hotel = await hold(page, byLabel("Hotel bookings"));
      const leads = await hold(page, byLabel("Leads"));
      await page.goto(CHATS.path);
      await expect(page).toHaveURL((url) => url.searchParams.get("session") === credentials.sessionId);
      await sidebarLink(page, hotel.page).click();
      await expectHeldOn(page, CHATS, hotel);
      await sidebarLink(page, leads.page).click();
      await expectHeldOn(page, CHATS, leads);
      await seededChatOpen();
      // Hotel bookings' code arrives first: that navigation was superseded, so nothing opens yet.
      const hotelLoaded = page.waitForEvent("requestfinished", (request) => hotel.url.test(request.url()));
      hotel.release();
      await hotelLoaded;
      await expectHeldOn(page, CHATS, leads);
      leads.release();
      await expectLanded(page, leads.page);
    });

    await test.step("Settings, Checkout, Stock balances, Stock purchasing, Customers: pages with URL effects, each left while the next loads", async () => {
      const chain = [byLabel("Checkout"), byLabel("Stock"), PURCHASING, byLabel("Customers"), byLabel("Today")];
      const held = await Promise.all(chain.map((target) => hold(page, target)));
      await page.goto("/admin/settings");
      let source = byLabel("Settings");
      await expectLanded(page, source);
      const search = page.getByRole("searchbox", { name: "Search catalog by name or SKU" });
      for (const next of held) {
        if (next.page !== PURCHASING) {
          await openHeld(page, source, next);
          source = next.page;
          continue;
        }
        // One real write from the page left behind: staff type in Stock balances' search while Stock
        // purchasing loads. The box shows it, but the write must not replace the destination's entry.
        await openHeld(page, source, next, async () => {
          await search.fill("late write");
          await expect(search).toHaveValue("late write");
          await expectHeldOn(page, source, next);
        });
        // Stock purchasing stays, as its own entry: Back reaches Stock balances, which never took the
        // dropped search, and Forward returns.
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expectLanded(page, PURCHASING);
        await page.goBack();
        await expectLanded(page, byLabel("Stock"));
        await expect(page).toHaveURL((url) => !url.searchParams.has("q"));
        await expect(search).toHaveValue("");
        await page.goForward();
        await expectLanded(page, PURCHASING);
        source = PURCHASING;
      }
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
