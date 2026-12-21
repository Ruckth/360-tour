// @vitest-environment happy-dom
import { unsafeHref } from "@/platform/href";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CouponEditor } from "@/components/admin/marketing/CouponEditor";
import { CouponsView } from "@/components/admin/marketing/CouponsView";
import {
  DEFAULT_COUPON_FILTERS,
  couponNetKey,
  couponQuick,
  readCouponFilters,
  writeCouponFilters,
} from "@/components/admin/marketing/coupon-quick-actions";
import { EMPTY_COUPON_FORM, couponFormFrom, discountFromTyping, duplicateCouponForm, duplicateNote, mergeSavedForm } from "@/components/admin/marketing/coupon-form";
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

  it("keeps Extend off once the stay dates have ended", () => {
    expect(couponQuick(row({ rules: { ...rules, stayTo: "2026-12-20" } }), [], TODAY, admin)).toMatchObject({ extend: true, stayEnded: true });
    expect(couponQuick(row({ rules: { ...rules, stayTo: TODAY } }), [], TODAY, admin).stayEnded).toBe(false);
    expect(couponQuick(row({}), [], TODAY, admin).stayEnded).toBe(false);
  });

  it("reads Net · 30 d only for a list that has coupons", () => {
    expect(couponNetKey(undefined)).toBeNull();
    expect(couponNetKey([])).toBe("");
    expect(couponNetKey([{ _id: "k2" as Id<"coupons"> }, { _id: "k1" as Id<"coupons"> }])).toBe("k1,k2");
    expect(couponNetKey(Array.from({ length: 600 }, (_, i) => ({ _id: `k${String(i).padStart(3, "0")}` as Id<"coupons"> })))?.split(",")).toHaveLength(500);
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

  it("copies the rules and campaign with an empty code, and clears dates already past", () => {
    const copy = duplicateCouponForm({ code: coupon.code, campaignId: "c1" as CampaignOption["_id"], rules }, TODAY);
    // bookFrom (Dec 1) has passed; bookTo (Dec 31) is still ahead.
    expect(copy.form).toEqual({ ...couponFormFrom({ code: coupon.code, campaignId: "c1" as CampaignOption["_id"], rules }), code: "", bookFrom: "" });
    expect(copy.form).toMatchObject({ value: "15", kind: "percent", bookTo: "2026-12-31", minNights: "2" });
    expect(copy).toMatchObject({ pastDates: 1, closedBranches: 0 });
    expect(duplicateNote(copy)).toBe("Past dates cleared");
    const ended = duplicateCouponForm({ code: "X", rules: { ...rules, bookTo: "2026-12-10", stayFrom: "2026-12-22", stayTo: "2026-12-20" } }, TODAY);
    expect(ended.form).toMatchObject({ bookFrom: "", bookTo: "", stayFrom: "2026-12-22", stayTo: "" });
  });

  it("leaves out branches that have closed and says how many", () => {
    const spa = { ...rules, scope: "services", eligibleKinds: ["service"], branchIds: ["b1", "b2", "b3"] } as unknown as CouponDetail["rules"];
    const copy = duplicateCouponForm({ code: "SPA", rules: spa }, TODAY, ["b1", "b9"]);
    expect(copy.form).toMatchObject({ allBranches: false, branches: ["b1"] });
    expect(duplicateNote(copy)).toBe("Past dates cleared · 2 closed branches left out");
    expect(duplicateNote({ pastDates: 0, closedBranches: 1 })).toBe("1 closed branch left out");
    // Open branches not known yet: keep them all.
    expect(duplicateCouponForm({ code: "SPA", rules: spa }, TODAY).form.branches).toEqual(["b1", "b2", "b3"]);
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

  it("says the stay window still ends first after an Extend", async () => {
    const withStay = { ...coupon, rules: { ...rules, stayTo: "2027-02-28" } } as CouponDetail;
    await render(
      createElement(CouponEditor, {
        detail: withStay, isNew: false, coupons: [withStay], campaigns: [], properties: [], today: TODAY, listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis",
        actions: { ...api(), saveCoupon: vi.fn(), testQuote: vi.fn() }, onCreated: vi.fn(),
      }),
    );
    await click(button("Extend"));
    await click(button("Extend 7 days"));
    expect(document.querySelector('[data-testid="toast"]')?.textContent).toMatch(/^SAMUI-15: Book until .*2027 · stays still end .*2027/);
  });

  it("keeps Extend off with the reason once the stay dates have ended", async () => {
    const actions = api();
    const ended = row({ rules: { ...rules, stayTo: "2026-12-20" } });
    await render(createElement(CouponsView, { coupons: [ended], campaigns: [], properties: [], today: TODAY, couponHref: (id) => unsafeHref(`/c/${id}`), newCouponHref: unsafeHref("/c/new"), actions }));
    await click(labelled("More actions for SAMUI-15"));
    const extend = [...document.querySelectorAll("button")].filter((el) => el.textContent?.startsWith("Extend"));
    expect(extend.map((el) => [el.textContent, el.disabled])).toEqual([["Extend 7 daysStay dates ended", true], ["Extend 30 daysStay dates ended", true]]);
    await click(extend[0]);
    expect(actions.changeCouponEnd).not.toHaveBeenCalled();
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

describe("Net · 30 d", () => {
  const view = (net: ComponentProps<typeof CouponsView>["net"]) => createElement(CouponsView, {
    coupons: [row({}), row({ _id: "k2" as Id<"coupons">, code: "SPA-10" })], campaigns: [], properties: [], today: TODAY,
    couponHref: (id) => unsafeHref(`/c/${id}`), newCouponHref: unsafeHref("/c/new"), net,
  });
  const cell = (code: string) => {
    const column = [...document.querySelectorAll("thead th")].findIndex((th) => th.textContent?.includes("Net · 30 d"));
    return [...document.querySelectorAll("tbody tr")].find((tr) => tr.textContent?.includes(code))!.querySelectorAll("td")[column]!;
  };
  const rows = [{ couponId: "k1" as Id<"coupons">, paidStays: 3, net: 1_234_500 }];

  it("reads a read that stopped early as Links and Campaigns do: Partial, ≥ on counted rows, — on the rest", async () => {
    await render(view({ status: "ready", from: "2026-11-21", to: "2026-12-20", truncated: true, rows }));
    expect(document.querySelector("thead")!.textContent).toContain("Partial");
    expect(cell("SAMUI-15").textContent).toBe("≥at least ฿12,345≥at least 3 paid");
    expect(cell("SPA-10").textContent).toBe("—Not counted, the read stopped early");
  });

  it("shows exact figures, and — for no sales, from a complete read", async () => {
    await render(view({ status: "ready", from: "2026-11-21", to: "2026-12-20", truncated: false, rows }));
    expect(document.body.textContent).not.toContain("Partial");
    expect(cell("SAMUI-15").textContent).toBe("฿12,345" + "3 paid");
    expect(cell("SPA-10").querySelector("span")!.getAttribute("title")).toBe("No sales with this code in the last 30 days");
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
    // Dec 1 opening has passed, so it isn't copied.
    expect(document.body.textContent).toContain("Give it a new code. Past dates cleared.");
  });

  it("goes back to % when a switched number is shortened: 150 → 15", async () => {
    await render(builder());
    const baht = () => document.querySelector('[aria-label="Baht"]');
    await type(discount(), "150");
    expect(document.body.textContent).toContain("Switched to ฿");
    expect(baht()?.getAttribute("aria-checked")).toBe("true");
    await type(discount(), "15");
    expect(document.body.textContent).not.toContain("Switched to ฿");
    expect(document.querySelector('[aria-label="Percent"]')?.getAttribute("aria-checked")).toBe("true");
    expect(button("15%")?.getAttribute("aria-pressed")).toBe("true");
    // A ฿ the user picked stays: 15 then 150 with ฿ chosen is ฿150, no hint.
    await click(baht());
    await type(discount(), "150");
    expect(baht()?.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).not.toContain("Switched to ฿");
  });

  it("says when a big number switched the unit to baht, and fills amounts from the chips", async () => {
    await render(builder());
    await type(discount(), "500");
    expect(document.body.textContent).toContain("Switched to ฿");
    expect(document.querySelector('[aria-label="Baht"]')?.getAttribute("aria-checked")).toBe("true");
    await click(button("15%"));
    expect(discount()?.value).toBe("15%");
    expect(document.body.textContent).not.toContain("Switched to ฿");
    expect(button("15%")?.getAttribute("aria-pressed")).toBe("true");
  });
});
