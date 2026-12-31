// @vitest-environment happy-dom
import { convexTest } from "convex-test";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import schema from "convex/schema";
import { asTestOwner, seedTestBranch } from "convex/testing/staff.test-support";
import { emptyStockRoles } from "convex/commerce/private/stockAccess";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commerce from "../../messages/commerce/en.json";
import { StockActivityView } from "@/components/stock/StockActivityView";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

/*
 * The real Activity screen and the real usePaginatedQuery, answered by the real listActivity, so cursors and split
 * pages behave as they do live. A live server keeps the end of a native `.paginate` page where it first fell, and of no
 * other kind of page: so does this client.
 */
const scope = vi.hoisted(() => ({ branchId: "" }));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: { id: scope.branchId, key: "beach", name: "Beach shop", slug: "beach", state: "active" }, branches: [] }),
}));
vi.mock("@/platform/navigation", () => {
  const params = new URLSearchParams();
  const router = { push: vi.fn(), replace: vi.fn(), latestLocation: () => ({ pathname: "/admin/stock/activity", search: "" }) };
  return { useRouter: () => router, useSearchParams: () => params, usePageSearchParams: () => params, usePathname: () => "/admin/stock/activity", usePagePathname: () => "/admin/stock/activity" };
});

const modules = import.meta.glob("/convex/**/*.ts");
const stock = api.commerce.stock;

async function database() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: "owner@example.com", emailVerified: true, tokenIdentifier: "owner" });
  const lead = t.withIdentity({ email: "lead@example.com", emailVerified: true, tokenIdentifier: "lead" });
  const { branchId, leadId } = await t.run(async (ctx) => {
    const branchId = await seedTestBranch(ctx);
    const leadId = await ctx.db.insert("staffGrants", { role: "manager", branchIds: [branchId], email: "lead@example.com", tokenIdentifier: "lead", createdAt: 1, updatedAt: 1, updatedByEmail: "owner@example.com" });
    return { branchId, leadId };
  });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: leadId, roles: { ...emptyStockRoles, lead: true }, expectedRevision: 0 });
  const productId = await lead.mutation(stock.saveProduct, { branchId, name: "Linen robe", vatProfile: "standard", variants: [{ label: "Medium", sku: "ROBE-M", price: 74_900 }] });
  const variantId = (await lead.query(stock.getProduct, { branchId, productId }))!.variants[0]._id;
  scope.branchId = branchId;
  let at = 1_000;
  /** Adds movements, each newer than the last one. A match is by the desk. */
  const add = (matches: boolean[], extra: { reasonCode?: string } = {}) => t.run(async (ctx) => {
    for (const match of matches) {
      at += 1;
      await ctx.db.insert("stockMovements", { fingerprint: 'seed',
        branchId, variantId, kind: "sale", delta: -1, before: 9, after: 8, sourceKey: `sale:page:${at}`, createdAt: at, itemLabel: "Linen robe · Medium",
        actor: match ? "x|desk" : "x|spa", actorLabel: match ? `desk-${at}@example.com` : "spa@example.com", ...extra,
      });
    }
  });
  return { lead, branchId, add };
}

/** convex-test's native cursors are lists of encoded strings; a convex-helpers stream's hold the raw index values. */
const isNativeCursor = (cursor: string) => cursor === "_end_cursor" || (JSON.parse(cursor) as unknown[]).every((key) => key === null || typeof key === "string");

type Read = { value?: unknown; ref: FunctionReference<"query">; args: Record<string, unknown>; listeners: Set<() => void> };
function liveClient(lead: Awaited<ReturnType<typeof database>>["lead"]) {
  const reads = new Map<string, Read>();
  let open = 0;
  const run = async (read: Read) => {
    open += 1;
    const options = read.args.paginationOpts as { cursor: string | null; endCursor?: string | null } | undefined;
    const last = read.value as { continueCursor?: string } | undefined;
    const pinned = options && last?.continueCursor && isNativeCursor(last.continueCursor);
    const args = pinned ? { ...read.args, paginationOpts: { ...options, endCursor: last.continueCursor } } : read.args;
    try {
      read.value = await lead.query(read.ref, args as never);
      read.listeners.forEach((listener) => listener());
    } finally {
      open -= 1;
    }
  };
  const client = {
    logger: console,
    watchQuery(ref: FunctionReference<"query">, args: Record<string, unknown> = {}) {
      const key = JSON.stringify([getFunctionName(ref), args]);
      let read = reads.get(key);
      if (!read) reads.set(key, read = { ref, args, listeners: new Set() });
      const current = read;
      return {
        localQueryResult: () => current.value,
        journal: () => undefined,
        onUpdate(listener: () => void) {
          current.listeners.add(listener);
          if (current.listeners.size === 1 && current.value === undefined) void run(current);
          return () => current.listeners.delete(listener);
        },
      };
    },
  };
  /** Waits until nothing is being read and nothing new was asked for. */
  const settle = async () => {
    for (let quiet = 0; quiet < 3;) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
      quiet = open === 0 ? quiet + 1 : 0;
    }
  };
  /** What a write does to a live client: every query on screen is read again. */
  const refresh = async () => {
    await act(async () => { await Promise.all([...reads.values()].filter((read) => read.listeners.size).map(run)); });
    await settle();
  };
  return { client: client as unknown as ConvexReactClient, settle, refresh };
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
const click = (element: HTMLElement) => act(async () => element.click());
/** Who is on each row of the list, top to bottom. */
const shown = () => [...document.querySelectorAll<HTMLElement>("tbody td[title]")].map((cell) => cell.title);

async function screen(db: Awaited<ReturnType<typeof database>>) {
  const live = liveClient(db.lead);
  await act(async () => root.render(createElement(ConvexProvider, { client: live.client },
    createElement(IntlProvider, { locale: "en", messages: commerce, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(StockActivityView)))));
  await live.settle();
  return live;
}
async function filterStaff(live: ReturnType<typeof liveClient>, value: string) {
  await click(button("Staff")!);
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Staff name or email"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
  await live.settle();
}
const others = (count: number) => Array.from<boolean>({ length: count }).fill(false);
const matches = (count: number) => Array.from<boolean>({ length: count }).fill(true);

describe("filtered Activity pages", () => {
  // Newest first, the only match is row N of 150.
  it.each([1, 50, 51, 99, 100, 101])("shows the only match at row %i", async (row) => {
    const db = await database();
    await db.add([...others(150 - row), true, ...others(row - 1)]);
    const live = await screen(db);
    await filterStaff(live, "desk");
    expect(shown()).toHaveLength(1);
    expect(button("Keep looking")).toBeUndefined();
  }, 30_000);

  it("keeps every row, once, when a match is posted while two pages are open", async () => {
    const db = await database();
    await db.add([...matches(30), ...others(90), ...matches(30)]);
    const live = await screen(db);
    await filterStaff(live, "desk");
    const first = shown();
    expect(first.length).toBeGreaterThanOrEqual(25);
    await click(button("Load older movements")!);
    await live.settle();
    const both = shown();
    expect(both).toHaveLength(60);
    await db.add([true]);
    await live.refresh();
    const after = shown();
    expect(new Set(after).size).toBe(after.length);
    expect(after).toHaveLength(61);
    expect(after.slice(1)).toEqual(both);
  }, 30_000);

  it("keeps stepping until the page is full, adding below what is already there", async () => {
    const db = await database();
    // Older first: a full step of matches, then one match in each step of 50 rows.
    await db.add([...matches(50), ...[0, 1, 2].flatMap(() => [...others(49), true])]);
    const live = await screen(db);
    await filterStaff(live, "desk");
    const rows = shown();
    expect(rows).toHaveLength(53);
    expect(new Set(rows).size).toBe(53);
  }, 30_000);

  it("applies two filters together", async () => {
    const db = await database();
    await db.add([true], { reasonCode: "damaged" });
    await db.add([false], { reasonCode: "damaged" });
    await db.add([true], { reasonCode: "lost" });
    await db.add(others(120));
    const live = await screen(db);
    await filterStaff(live, "desk");
    expect(shown()).toHaveLength(2);
    const press = (element: Element) => act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await press(document.querySelector('[aria-label="Reason"]')!);
    await press([...document.querySelectorAll('[role="option"]')].find((option) => option.textContent === "Damaged")!);
    await live.settle();
    expect(shown()).toEqual([expect.stringMatching(/^desk-1001@/)]);
  }, 30_000);
});
