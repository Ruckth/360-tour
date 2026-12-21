// @vitest-environment happy-dom
import { unsafeHref } from "@/platform/href";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CouponEditor } from "@/components/admin/marketing/CouponEditor";
import { CouponsView } from "@/components/admin/marketing/CouponsView";
import {
  DEFAULT_COUPON_FILTERS,
  couponQuick,
  readCouponFilters,
  writeCouponFilters,
} from "@/components/admin/marketing/coupon-quick-actions";
import { EMPTY_COUPON_FORM, couponFormFrom, discountFromTyping, duplicateCouponForm, mergeSavedForm } from "@/components/admin/marketing/coupon-form";
import type { CampaignOption, CouponDetail, CouponRow, LinkRow } from "@/components/admin/marketing/types";

vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));

const TODAY = "2026-12-21";
const rules = {
  _id: "v1" as Id<"couponVersions">, _creationTime: 0, couponId: "k1" as Id<"coupons">, version: 3, benefit: { kind: "percent", percent: 1500 },
  scope: "accommodation", bookFrom: "2026-12-01", bookTo: "2026-12-31", minNights: 2, createdAt: 0, createdByEmail: "a@example.com",
} as CouponDetail["rules"];
const coupon = {
  _id: "k1" as Id<"coupons">, _creationTime: 0, code: "SAMUI-15", status: "active", currentVersion: 3, used: 4, discountGranted: 1_200_000,
  createdAt: 0, updatedAt: 0, updatedByEmail: "a@example.com", rules, versions: [rules], links: [], redemptions: [],
} as CouponDetail;
const link = (patch: Partial<LinkRow>) =>
  ({
    _id: "l1" as Id<"marketingLinks">, _creationTime: 0, slug: "lobby", name: "Lobby card", couponId: coupon._id, destination: { kind: "home" }, entry: "qr",
    status: "active", opens: 0, createdAt: 0, updatedAt: 0, updatedByEmail: "a@example.com", campaignName: "", shortUrlPath: "/lobby", ...patch,
  }) as LinkRow;
const row = (patch: Partial<CouponRow>) => ({ ...coupon, ...patch }) as CouponRow;
const admin = { draft: true, publish: true };
const marketer = { draft: true, publish: false };
const viewer = { draft: false, publish: false };

describe("coupon list filters in the URL", () => {
  it("reads and writes status, search and campaign", () => {
    const filters = readCouponFilters(new URLSearchParams("status=paused&q=spa&campaign=none"));
    expect(filters).toEqual({ tab: "paused", query: "spa", campaign: "none" });
    expect(writeCouponFilters(filters).toString()).toBe("status=paused&q=spa&campaign=none");
    expect(writeCouponFilters(DEFAULT_COUPON_FILTERS).toString()).toBe("");
  });

  it("ignores values it doesn't know", () => {
    expect(readCouponFilters(new URLSearchParams(`status=gone&campaign=../x&q=${"a".repeat(200)}`))).toEqual({ tab: "all", query: "a".repeat(120), campaign: "all" });
  });
});

describe("what a coupon offers from its row and page", () => {
  it("gives an admin every change on a live coupon with a close date", () => {
    const quick = couponQuick(row({}), [link({})], TODAY, admin);
    expect(quick).toMatchObject({ qr: true, pause: true, resume: false, extend: true, endToday: true, duplicate: true, archive: true });
    expect(quick.liveLink?._id).toBe("l1");
  });

  it("keeps publishing changes and live edits from a marketer, but lets them duplicate and edit drafts", () => {
    expect(couponQuick(row({}), [], TODAY, marketer)).toMatchObject({ pause: false, extend: false, endToday: false, duplicate: true, archive: false });
    expect(couponQuick(row({ status: "draft" }), [], TODAY, marketer)).toMatchObject({ extend: true, endToday: false });
    expect(couponQuick(row({}), [], TODAY, viewer)).toMatchObject({ pause: false, extend: false, duplicate: false, archive: false });
  });

  it("offers Extend only with a close date, and End today only while it's open", () => {
    expect(couponQuick(row({ rules: { ...rules, bookTo: undefined } }), [], TODAY, admin)).toMatchObject({ extend: false, endToday: true });
    expect(couponQuick(row({ rules: { ...rules, bookTo: TODAY } }), [], TODAY, admin).endToday).toBe(false);
    expect(couponQuick(row({ rules: { ...rules, bookFrom: "2027-01-01" } }), [], TODAY, admin).endToday).toBe(false);
    expect(couponQuick(row({ status: "paused" }), [], TODAY, admin)).toMatchObject({ pause: false, resume: true, endToday: true, qr: false });
    expect(couponQuick(row({ status: "archived" }), [], TODAY, admin)).toMatchObject({ extend: false, endToday: false, archive: false, duplicate: true });
  });

  it("copies only a published link that suggests this coupon", () => {
    expect(couponQuick(row({}), [link({ status: "draft" })], TODAY, admin).liveLink).toBeUndefined();
    expect(couponQuick(row({}), [link({ couponId: "k2" as Id<"coupons"> })], TODAY, admin).liveLink).toBeUndefined();
    // Without a live link only someone who can publish one gets the QR card.
    expect(couponQuick(row({}), [], TODAY, marketer).qr).toBe(false);
  });
});

describe("discount typing and Duplicate", () => {
  it("switches % to ฿ for a whole number over 100", () => {
    expect(discountFromTyping("500", "percent")).toEqual({ kind: "fixed", value: "500", switched: true });
    expect(discountFromTyping("1,500", "percent")).toMatchObject({ kind: "fixed", switched: true });
    expect(discountFromTyping("50", "percent")).toEqual({ kind: "percent", value: "50", switched: false });
    expect(discountFromTyping("100", "percent")).toMatchObject({ kind: "percent", switched: false });
    // A typed unit wins: "150%" stays a (too big) percent, "฿20" is baht.
    expect(discountFromTyping("150%", "percent")).toMatchObject({ kind: "percent", switched: false });
    expect(discountFromTyping("฿20", "percent")).toMatchObject({ kind: "fixed", value: "20", switched: false });
    expect(discountFromTyping("500", "fixed")).toMatchObject({ kind: "fixed", switched: false });
  });

  it("copies the rules and campaign with an empty code", () => {
    const copy = duplicateCouponForm({ code: coupon.code, campaignId: "c1" as CampaignOption["_id"], rules });
    expect(copy).toEqual({ ...couponFormFrom({ code: coupon.code, campaignId: "c1" as CampaignOption["_id"], rules }), code: "" });
    expect(copy).toMatchObject({ value: "15", kind: "percent", bookTo: "2026-12-31", minNights: "2" });
  });

  it("takes a new saved close date unless the field was edited", () => {
    const before = { ...EMPTY_COUPON_FORM, code: "A", value: "15", bookTo: "2026-12-31" };
    const saved = { ...before, bookTo: "2027-01-07" };
    expect(mergeSavedForm({ ...before, value: "20" }, before, saved)).toEqual({ ...saved, value: "20" });
    expect(mergeSavedForm({ ...before, bookTo: "2027-02-01" }, before, saved).bookTo).toBe("2027-02-01");
  });
});

let root: Root;
const render = (node: ReactNode) => act(async () => root.render(createElement(ConfirmProvider, null, node)));
const button = (text: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === text);
const labelled = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const type = (el: HTMLInputElement | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const api = () => ({
  setCouponStatus: vi.fn().mockResolvedValue(null),
  changeCouponEnd: vi.fn().mockResolvedValue({ version: 4, bookTo: "2027-01-07", previousBookTo: "2026-12-31" }),
  saveLink: vi.fn(),
  setLinkStatus: vi.fn(),
  checkSlug: vi.fn(),
  saveCampaign: vi.fn(),
});

describe("coupon quick changes", () => {
  it("pauses from the row menu without a confirm, and Undo resumes", async () => {
    const actions = api();
    await render(createElement(CouponsView, { coupons: [row({})], campaigns: [], properties: [], today: TODAY, couponHref: (id) => unsafeHref(`/c/${id}`), newCouponHref: unsafeHref("/c/new"), actions }));
    await click(labelled("More actions for SAMUI-15"));
    await click(button("Pause"));
    expect(actions.setCouponStatus).toHaveBeenNthCalledWith(1, { couponId: "k1", status: "paused", expectedStatus: "active" });
    expect(document.body.textContent).toContain("SAMUI-15 paused");
    await click(button("Undo"));
    expect(actions.setCouponStatus).toHaveBeenNthCalledWith(2, { couponId: "k1", status: "active", expectedStatus: "paused" });
  });

  it("extends from the coupon page, and Undo restores the old close date on the new version", async () => {
    const actions = { ...api(), saveCoupon: vi.fn(), testQuote: vi.fn() };
    await render(
      createElement(CouponEditor, {
        detail: coupon, isNew: false, coupons: [coupon], campaigns: [], properties: [], today: TODAY, listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis",
        actions, onCreated: vi.fn(),
      }),
    );
    await click(button("Extend"));
    await click(button("Extend 7 days"));
    expect(actions.changeCouponEnd).toHaveBeenNthCalledWith(1, { couponId: "k1", change: { kind: "extend", days: 7 }, expectedVersion: 3 });
    expect(document.body.textContent).toContain("SAMUI-15 now closes");
    await click(button("Undo"));
    expect(actions.changeCouponEnd).toHaveBeenNthCalledWith(2, { couponId: "k1", change: { kind: "restore", bookTo: "2026-12-31" }, expectedVersion: 4 });
  });

  it("asks before End today", async () => {
    const actions = { ...api(), saveCoupon: vi.fn(), testQuote: vi.fn() };
    await render(
      createElement(CouponEditor, {
        detail: coupon, isNew: false, coupons: [coupon], campaigns: [], properties: [], today: TODAY, listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis",
        actions, onCreated: vi.fn(),
      }),
    );
    await click(labelled("More actions for SAMUI-15"));
    await click(button("End today"));
    expect(actions.changeCouponEnd).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("End SAMUI-15 today?");
    await click([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((el) => el.textContent?.trim() === "End today"));
    expect(actions.changeCouponEnd).toHaveBeenCalledWith({ couponId: "k1", change: { kind: "end_today" }, expectedVersion: 3 });
  });
});

describe("the builder", () => {
  const builder = (fromCouponId?: string) =>
    createElement(CouponEditor, {
      isNew: true, fromCouponId, coupons: [coupon], campaigns: [], properties: [], today: TODAY, listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis",
      actions: { ...api(), saveCoupon: vi.fn(), testQuote: vi.fn() }, onCreated: vi.fn(),
    });
  const code = () => document.querySelector<HTMLInputElement>('input[id$="-code"]');
  const discount = () => document.querySelector<HTMLInputElement>('input[id$="-value"]');

  it("starts Duplicate from the coupon's rules, with the code empty and focused", async () => {
    await render(builder("k1"));
    expect(document.body.textContent).toContain("Based on SAMUI-15");
    expect(code()?.value).toBe("");
    expect(document.activeElement).toBe(code());
    expect(discount()?.value).toBe("15%");
  });

  it("says when a big number switched the unit to baht, and fills amounts from the chips", async () => {
    await render(builder());
    await type(discount(), "500");
    expect(document.body.textContent).toContain("Switched to ฿");
    expect(document.querySelector('[aria-label="Baht"]')?.getAttribute("aria-checked") ?? document.querySelector('[aria-label="Baht"]')?.getAttribute("data-state")).toMatch(/true|on/);
    await click(button("15%"));
    expect(discount()?.value).toBe("15%");
    expect(document.body.textContent).not.toContain("Switched to ฿");
    expect(button("15%")?.getAttribute("aria-pressed")).toBe("true");
  });
});
