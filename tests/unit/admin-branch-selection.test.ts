import type { Id } from "convex/_generated/dataModel";
import { describe, expect, it } from "vitest";
import { BRANCH_STATE_META } from "@/components/admin/branch/branch-pills";
import { branchReadOnlyRoute, branchReturnHref, branchRouteScope, branchStorageKeys, branchSwitchHref, resolveWorkingBranch } from "@/components/admin/branch/branch-selection";

const branch = (id: string) => ({ id: id as Id<"branches"> });
const samui = branch("samui");
const phuket = branch("phuket");
const both = [samui, phuket];

describe("working branch selection", () => {
  it("has no branch without assignments", () => {
    expect(resolveWorkingBranch([], { session: "samui", device: "samui" })).toEqual({ kind: "none" });
  });

  it("selects the only branch without asking", () => {
    expect(resolveWorkingBranch([samui], {})).toEqual({ kind: "selected", id: "samui" });
  });

  it("asks a first-time person with two branches to choose", () => {
    expect(resolveWorkingBranch(both, {})).toEqual({ kind: "choose" });
  });

  it("prefers this tab, then the last branch on this device", () => {
    expect(resolveWorkingBranch(both, { session: "phuket", device: "samui" })).toEqual({ kind: "selected", id: "phuket" });
    expect(resolveWorkingBranch(both, { device: "phuket" })).toEqual({ kind: "selected", id: "phuket" });
  });

  it("never lets a stored choice grant access", () => {
    expect(resolveWorkingBranch(both, { session: "chiang-mai", device: "krabi" })).toEqual({ kind: "choose" });
    expect(resolveWorkingBranch([samui], { session: "phuket", device: "phuket" })).toEqual({ kind: "selected", id: "samui" });
  });

  it("keeps the branch this tab is working in", () => {
    expect(resolveWorkingBranch(both, { current: "phuket", session: "samui", device: "samui" })).toEqual({ kind: "selected", id: "phuket" });
  });

  it("moves to a remaining branch and names the lost one when access is removed mid-session", () => {
    expect(resolveWorkingBranch([samui], { current: "phuket", device: "phuket" })).toEqual({ kind: "selected", id: "samui", revokedId: "phuket" });
    // The device's last branch wins when it is still assigned.
    const krabi = branch("krabi");
    expect(resolveWorkingBranch([samui, krabi], { current: "phuket", device: "krabi" })).toEqual({ kind: "selected", id: "krabi", revokedId: "phuket" });
    expect(resolveWorkingBranch([samui, krabi], { current: "phuket" })).toEqual({ kind: "selected", id: "samui", revokedId: "phuket" });
  });

  it("makes checkout and receipts read-only, and nothing else", () => {
    for (const path of ["/admin/checkout", "/admin/checkout/preview", "/admin/receipt", "/admin/receipt/order123"]) expect(branchReadOnlyRoute(path), path).toBe(true);
    for (const path of ["/admin/chats", "/admin/hotel", "/admin/checkouts", "/admin/settings"]) expect(branchReadOnlyRoute(path), path).toBe(false);
  });

  it("keeps each person's choice apart on a shared device", () => {
    expect(branchStorageKeys("niran@example.com")).toEqual({ session: "admin:branch:niran@example.com", device: "admin:last-branch:niran@example.com" });
    expect(branchStorageKeys(null).session).not.toBe(branchStorageKeys("niran@example.com").session);
  });

  it("labels every state from one map: Active success, Setup warning, Suspended danger, Archived muted", () => {
    expect(BRANCH_STATE_META).toEqual({
      active: { tone: "success", label: "Active" },
      setup: { tone: "warning", label: "Setup · hidden from guests" },
      suspended: { tone: "danger", label: "Suspended · no new sales" },
      archived: { tone: "muted", label: "Archived · read only" },
    });
  });

  it("distinguishes company, resort desk and working branch routes", () => {
    for (const path of ["/admin/settings", "/admin/marketing", "/admin/marketing/dashboard", "/admin/leads", "/admin/customers", "/admin/customers/k57abc"]) expect(branchRouteScope(path), path).toBe("company");
    for (const path of ["/admin/chats", "/admin/hotel"]) expect(branchRouteScope(path), path).toBe("resort");
    for (const path of ["/admin/checkout", "/admin/settingsx"]) expect(branchRouteScope(path), path).toBe("branch");
  });

  it("drops the old branch's URL state on a switch, keeping only the tab", () => {
    expect(branchSwitchHref("/admin/chats", new URLSearchParams("session=s1&q=maya&state=open"))).toBeNull();
    expect(branchSwitchHref("/admin/staff/calendar", new URLSearchParams("appointment=appt1&date=2026-12-02&staff=staff1"))).toBe("/admin/staff/calendar");
    expect(branchSwitchHref("/admin/hotel", new URLSearchParams("booking=stay1&q=maya"))).toBeNull();
    expect(branchSwitchHref("/admin/questions", new URLSearchParams("tab=facts&q=pool"))).toBe("/admin/questions?tab=facts");
    expect(branchSwitchHref("/admin/properties/villa-1", new URLSearchParams())).toBe("/admin/properties");
    expect(branchSwitchHref("/admin/settings", new URLSearchParams("tab=team&draft=1"))).toBeNull();
    expect(branchSwitchHref("/admin/marketing/coupons/coupon-1", new URLSearchParams("draft=1"))).toBeNull();
    expect(branchSwitchHref("/admin/checkout", new URLSearchParams("order=o1"))).toBeNull();
    expect(branchSwitchHref("/admin/receipt/o1", new URLSearchParams("print=1"))).toBeNull();
  });
});

describe("branchReturnHref (D04)", () => {
  it("keeps the path, tab and open record, and drops filters and search", () => {
    expect(branchReturnHref("/admin/staff/calendar", new URLSearchParams("appointment=appt1&date=2026-12-02&staff=staff1"))).toBe("/admin/staff/calendar?appointment=appt1");
    expect(branchReturnHref("/admin/properties/p1", new URLSearchParams("tab=rooms"))).toBe("/admin/properties/p1?tab=rooms");
  });
  it("offers nothing when the switch drops nothing, or on resort, company and till pages", () => {
    expect(branchReturnHref("/admin/staff/calendar", new URLSearchParams())).toBeNull();
    expect(branchReturnHref("/admin/hotel", new URLSearchParams("booking=stay1"))).toBeNull();
    expect(branchReturnHref("/admin/chats", new URLSearchParams("session=chat1"))).toBeNull();
    expect(branchReturnHref("/admin/settings", new URLSearchParams("tab=team&x=1"))).toBeNull();
    expect(branchReturnHref("/admin/checkout", new URLSearchParams("q=1"))).toBeNull();
  });
});
