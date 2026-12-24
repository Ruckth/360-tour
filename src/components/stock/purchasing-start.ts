import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { PURCHASING_TABS, type validatePurchasingSearch } from "./purchasing-location";

// Where Stock › Purchasing opens when its link names no tab: the tab this device last chose today, else where this
// person has work, else the tab from an earlier day. A link that says anything about the queue always wins.

type Queue = ReturnType<typeof validatePurchasingSearch>;
export type PurchasingTab = NonNullable<Queue["tab"]>;
export type PurchasingStart = { tab: PurchasingTab } & Partial<Pick<Queue, "requestFilter" | "orderFilter" | "holdStatus">>;
/** The waiting jobs of `commerce/stockToday:summary` that Purchasing can open on; one the person can't act on is left out. */
export type PurchasingJobs = Pick<FunctionReturnType<typeof api.commerce.stockToday.summary>, "requestsToApprove" | "requestsToOrder" | "deliveriesDue" | "heldDeliveries">;
export type RememberedTab = { tab: PurchasingTab; day: string };

const KEY = "stock.purchasing.tab";

/** A plain link to the page. `returnTo` only says where Back goes. */
export function opensPlain(queue: Queue) {
  return Object.entries(queue).every(([name, value]) => name === "returnTo" || value === undefined);
}

/** The first queue with work for this person's roles. */
export function workTab(jobs: PurchasingJobs): PurchasingStart | null {
  if (jobs.requestsToApprove) return { tab: "requests", requestFilter: "awaiting_approval" };
  if (jobs.requestsToOrder) return { tab: "requests", requestFilter: "approved" };
  if (jobs.deliveriesDue) return { tab: "orders", orderFilter: "due" };
  if (jobs.heldDeliveries) return { tab: "holds", holdStatus: "open" };
  return null;
}

/** Undefined while the waiting jobs are still loading and nothing chosen today decides without them. */
export function startingTab(remembered: RememberedTab | null, today: string, jobs: PurchasingJobs | undefined): PurchasingStart | undefined {
  if (remembered?.day === today) return { tab: remembered.tab };
  if (!jobs) return undefined;
  return workTab(jobs) ?? { tab: remembered?.tab ?? "orders" };
}

export function rememberedTab(): RememberedTab | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<RememberedTab> | null;
    const tab = PURCHASING_TABS.find((id) => id === stored?.tab);
    return tab && typeof stored?.day === "string" ? { tab, day: stored.day } : null;
  } catch {
    return null;
  }
}

export function rememberTab(tab: PurchasingTab, day: string) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ tab, day }));
  } catch {
    // Ignore: the tab just isn't remembered.
  }
}
