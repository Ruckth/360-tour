// @vitest-environment happy-dom
import { unsafeHref } from "@/platform/href";
import { chooseOption } from "../support/select-field";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import type { Id } from "convex/_generated/dataModel";
import { evaluateOffer, type QuoteLine } from "convex/shared/offers";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { historyChanges } from "@/components/admin/RecordHistoryPanel";
import { CampaignsView } from "@/components/admin/marketing/CampaignsView";
import { TestQuotePanel } from "@/components/admin/marketing/TestQuotePanel";
import { CouponEditor } from "@/components/admin/marketing/CouponEditor";
import { LinksView, readLinkFilters, writeLinkFilters } from "@/components/admin/marketing/LinksView";
import { EMPTY_COUPON_FORM, couponFormErrors, couponFormFrom, couponFormKey, couponRulesFrom, rulesChanged, type CouponForm } from "@/components/admin/marketing/coupon-form";
import { countLabel, couponItemsLabel, directOfferApplied, generatedTerms, offerHeadline, qrDirectPercent, scopeLabel } from "@/components/admin/marketing/marketing-format";
import { errorText } from "@/shared/format/errors";
import type { CampaignRow, CouponDetail, LinkRow } from "@/components/admin/marketing/types";

const form = (patch: Partial<CouponForm>): CouponForm => ({ ...EMPTY_COUPON_FORM, code: "SPA-10", value: "10", ...patch });

describe("coupon editor dirty check", () => {
  it("ignores formatting, villa order and surrounding spaces", () => {
    const saved = form({ maxSaving: "3,000", allVillas: false, villas: ["alpha", "beta"], terms: "Book direct" });
    const typed = form({ maxSaving: "3000", allVillas: false, villas: ["beta", "alpha"], terms: "Book direct ", code: "spa-10" });
    expect(couponFormKey(typed)).toBe(couponFormKey(saved));
  });

  it("matches the form rebuilt from what was just saved", () => {
    const typed = form({ maxSaving: "3000", budget: "80000", allVillas: false, villas: ["beta", "alpha"], terms: " Stay 2 nights " });
    const rebuilt = couponFormFrom({ code: "SPA-10", rules: couponRulesFrom(typed) });
    expect(rebuilt.maxSaving).toBe("3,000");
    expect(rebuilt.villas).toEqual(["alpha", "beta"]);
    expect(couponFormKey(rebuilt)).toBe(couponFormKey(typed));
  });

  it("still counts real edits and unparsable text", () => {
    const base = form({});
    expect(couponFormKey(form({ value: "15" }))).not.toBe(couponFormKey(base));
    expect(couponFormKey(form({ campaignId: "c1" }))).not.toBe(couponFormKey(base));
    expect(couponFormKey(form({ budget: "abc" }))).not.toBe(couponFormKey(base));
  });
});

describe("coupon form validation", () => {
  it("needs at least 3 characters, like saveCoupon", () => {
    expect(couponFormErrors(form({ code: "AB" }), { takenCodes: [] }).code).toBe("Use at least 3 characters");
    expect(couponFormErrors(form({ code: "ABC" }), { takenCodes: [] }).code).toBeUndefined();
    expect(couponFormErrors(form({ code: "A".repeat(33) }), { takenCodes: [] }).code).toBe("Keep it to 32 characters");
  });

  it("rejects 0 in the optional limits instead of letting the backend refuse it", () => {
    const errors = couponFormErrors(form({ maxSaving: "0", minNights: "0", minSubtotal: "0", usageLimit: "0", budget: "0" }), { takenCodes: [] });
    expect(errors).toMatchObject({
      maxSaving: "Leave empty for no limit",
      minNights: "Leave empty for no minimum",
      minSubtotal: "Leave empty for no minimum",
      usageLimit: "Leave empty for no limit",
      budget: "Leave empty for no limit",
    });
  });

  it("accepts positive whole numbers only", () => {
    expect(couponFormErrors(form({ budget: "1,500" }), { takenCodes: [] }).budget).toBeUndefined();
    expect(couponFormErrors(form({ budget: "12.5" }), { takenCodes: [] }).budget).toBe("Use a whole number");
    expect(couponFormErrors(form({ budget: "99999999999999999999" }), { takenCodes: [] }).budget).toBe("Use a whole number");
  });
});

describe("coupon item kinds and branches (shop W12a)", () => {
  it("saves services alone as a legacy coupon, and other kinds in a fixed order", () => {
    expect(couponRulesFrom(form({ scope: "services" })).eligibleKinds).toBeUndefined();
    expect(couponRulesFrom(form({ scope: "services", items: ["product", "service"] })).eligibleKinds).toEqual(["service", "product"]);
    expect(couponRulesFrom(form({ scope: "accommodation_and_services", items: ["addon"] })).eligibleKinds).toEqual(["addon"]);
    expect(couponRulesFrom(form({ scope: "accommodation", items: ["product"] })).eligibleKinds).toBeUndefined();
  });

  it("limits only items-only coupons to chosen branches", () => {
    const chosen = { allBranches: false, branches: ["b2", "b1"] };
    expect(couponRulesFrom(form({ scope: "services", ...chosen })).branchIds).toEqual(["b1", "b2"]);
    expect(couponRulesFrom(form({ scope: "services", ...chosen, allBranches: true })).branchIds).toBeUndefined();
    expect(couponRulesFrom(form({ scope: "accommodation_and_services", ...chosen })).branchIds).toBeUndefined();
  });

  it("asks for at least one kind and one branch", () => {
    expect(couponFormErrors(form({ scope: "services", items: [] }), { takenCodes: [] }).items).toBe("Choose at least one kind of item");
    expect(couponFormErrors(form({ scope: "accommodation", items: [] }), { takenCodes: [] }).items).toBeUndefined();
    expect(couponFormErrors(form({ scope: "services", allBranches: false, branches: [] }), { takenCodes: [] }).branches).toBe("Choose at least one branch");
  });

  it("round-trips saved kinds and branches and counts a change as a new version", () => {
    const typed = form({ scope: "services", items: ["product", "addon"], allBranches: false, branches: ["b1"] });
    const rules = couponRulesFrom(typed);
    const rebuilt = couponFormFrom({ code: "SPA-10", rules });
    expect(rebuilt).toMatchObject({ items: ["addon", "product"], allBranches: false, branches: ["b1"] });
    expect(couponFormKey(rebuilt)).toBe(couponFormKey(typed));
    const saved = { ...rules, _id: "v1", _creationTime: 0, couponId: "k1", version: 1, createdAt: 0, createdByEmail: "a@example.com" } as unknown as Parameters<typeof rulesChanged>[1];
    expect(rulesChanged(rules, saved)).toBe(false);
    expect(rulesChanged(couponRulesFrom({ ...typed, items: ["product"] }), saved)).toBe(true);
    expect(rulesChanged(couponRulesFrom({ ...typed, branches: ["b2"] }), saved)).toBe(true);
  });

  it("describes what a coupon covers on lists, terms and the QR card", () => {
    expect(couponItemsLabel(undefined)).toBe("Spa");
    expect(couponItemsLabel(["service", "product"])).toBe("Spa & products");
    expect(couponItemsLabel(["service", "addon", "product"])).toBe("Spa, add-ons & products");
    expect(scopeLabel("services", undefined, (slug) => slug, ["product"])).toBe("Products");
    expect(scopeLabel("accommodation_and_services", undefined, (slug) => slug)).toBe("Stays (all villas) & spa");
    expect(scopeLabel("accommodation_and_services", undefined, (slug) => slug, ["addon", "product"])).toBe("Stays (all villas), add-ons & products");
    expect(generatedTerms({ benefit: { kind: "percent", percent: 1000 }, scope: "services", eligibleKinds: ["product"] })).toContain("Products only, gift vouchers and fees excluded");
    expect(generatedTerms({ benefit: { kind: "percent", percent: 1000 }, scope: "services" })).toContain("Spa services only, extras excluded");
    expect(offerHeadline({ kind: "percent", percent: 1000 }, "services", ["service", "product"]).sub).toBe("on spa & products");
    expect(offerHeadline({ kind: "percent", percent: 1000 }, "services").sub).toBe("on spa treatments");
    expect(offerHeadline({ kind: "percent", percent: 1000 }, "accommodation_and_services", ["service", "product"]).sub).toBe("on villas, spa & products");
    expect(offerHeadline({ kind: "percent", percent: 1000 }, "accommodation_and_services").sub).toBe("on villas and spa treatments");
  });
});

describe("test quote direct-offer row", () => {
  const stay: QuoteLine = { id: "accommodation", kind: "accommodation", propertySlug: "a", checkIn: "2026-12-01", checkOut: "2026-12-03", nights: 2, amount: 900000 };
  const spa: QuoteLine = { id: "service-0", kind: "service", label: "Massage", amount: 200000 };
  const coupon = (scope: "services" | "accommodation", percent: number) =>
    ({ code: "X", version: 1, status: "active", benefit: { kind: "percent", percent }, scope, used: 0, discountGranted: 0 }) as const;

  it("is applied when a services coupon stacks on it", () => {
    const result = evaluateOffer({ lines: [stay, spa], directDiscountPercent: 1500, today: "2026-11-08", coupon: coupon("services", 2000) });
    expect(result.applied).toBe("coupon");
    expect(directOfferApplied(result)).toBe(true);
  });

  it("is not applied when an accommodation coupon replaces it", () => {
    const result = evaluateOffer({ lines: [stay], directDiscountPercent: 1500, today: "2026-11-08", coupon: coupon("accommodation", 2000) });
    expect(directOfferApplied(result)).toBe(false);
  });

  it("is applied when it wins on its own", () => {
    const result = evaluateOffer({ lines: [stay], directDiscountPercent: 1500, today: "2026-11-08", coupon: coupon("accommodation", 1000) });
    expect(directOfferApplied(result)).toBe(true);
  });
});

describe("errorText", () => {
  it("shows the ConvexError message", () => {
    expect(errorText(new ConvexError({ code: "villa_not_public", message: "Publish the villa first" }), "fallback")).toBe("Publish the villa first");
  });

  it("falls back to the dev message, then the fallback", () => {
    expect(errorText(new Error("[CONVEX M(marketing/commands/saveLink:saveLink)] Uncaught Error: Slug taken\n  at handler"), "fallback")).toBe("Slug taken");
    expect(errorText("nope", "fallback")).toBe("fallback");
  });
});

describe("qrDirectPercent", () => {
  const villas = [
    { slug: "a", status: "active", directDiscountPercent: 1000 },
    { slug: "b", status: "active", directDiscountPercent: 2000 },
    { slug: "c", status: "draft", directDiscountPercent: 500 },
  ] as const;

  it("uses the destination villa's own percent", () => {
    expect(qrDirectPercent({ kind: "villa", propertySlug: "a" }, villas)).toBe(10);
    expect(qrDirectPercent({ kind: "booking", propertySlug: "b" }, villas)).toBe(20);
  });

  it("promises only what every public villa gives elsewhere", () => {
    expect(qrDirectPercent({ kind: "home" }, villas)).toBe(10);
    expect(qrDirectPercent({ kind: "booking" }, villas)).toBe(10);
  });

  it("promises nothing for a villa guests can't book", () => {
    expect(qrDirectPercent({ kind: "villa", propertySlug: "c" }, villas)).toBe(0);
    expect(qrDirectPercent({ kind: "home" }, [])).toBe(0);
  });
});

describe("countLabel", () => {
  it("marks capped counts as lower bounds", () => {
    expect(countLabel(500, true)).toBe("500+");
    expect(countLabel(1234)).toBe("1,234");
  });
});

vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));

const campaign = {
  _id: "c1" as Id<"marketingCampaigns">,
  _creationTime: 0,
  name: "November escape",
  source: "facebook",
  medium: "social",
  status: "draft",
  createdAt: 0,
  updatedAt: 0,
  updatedByEmail: "a@example.com",
  linkCount: 0,
  couponCount: 0,
  opens: 0,
  countsCapped: false,
} as CampaignRow;

let root: Root;
const render = (node: ReactNode) => act(async () => root.render(createElement(ConfirmProvider, null, node)));
const button = (text: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === text);
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const escape = () => act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
const input = (placeholder: string) => document.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
const type = (el: HTMLInputElement | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
const NAME = "e.g. Facebook · December getaway";

const actions = () => ({ saveCampaign: vi.fn().mockResolvedValue("c2"), setCampaignStatus: vi.fn().mockResolvedValue(null) });
const campaigns = (a: ReturnType<typeof actions>, row = campaign) =>
  createElement(CampaignsView, { campaigns: [row], links: [], coupons: [], today: "2026-11-08", linksHref: unsafeHref("/l"), couponHref: (id) => unsafeHref(`/c/${id}`), actions: a });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("marketing editor sheets", () => {
  it("asks before discarding unsaved edits, and keeps them on Keep editing", async () => {
    await render(campaigns(actions()));
    await click(button("New campaign"));
    expect(input(NAME)).not.toBeNull();
    await type(input(NAME), "Spa week");

    await click(button("Cancel"));
    expect(document.body.textContent).toContain("Discard unsaved changes?");
    await click(button("Keep editing"));
    expect(input(NAME)?.value).toBe("Spa week");

    await escape();
    await click(button("Discard"));
    expect(input(NAME)).toBeNull();
  });

  it("closes an untouched editor without asking", async () => {
    await render(campaigns(actions()));
    await click(button("New campaign"));
    await click(button("Cancel"));
    expect(document.body.textContent).not.toContain("Discard unsaved changes?");
    expect(input(NAME)).toBeNull();
  });

  it("saves with the trimmed args, closes and reports it", async () => {
    const a = actions();
    await render(campaigns(a));
    await click(button("New campaign"));
    await type(input(NAME), " Spa week ");
    const [source, medium] = document.querySelectorAll<HTMLInputElement>("input[list]");
    await type(source, "Facebook");
    await type(medium, "Social");
    await click(button("Save draft"));
    expect(a.saveCampaign).toHaveBeenCalledWith({ campaignId: undefined, name: "Spa week", source: "facebook", medium: "social", startsOn: undefined, endsOn: undefined, budget: undefined, notes: undefined });
    expect(input(NAME)).toBeNull();
    expect(document.body.textContent).toContain("Created Spa week as a draft");
  });

  it("creates and starts in one step from a preset chip, with Undo back to draft", async () => {
    const a = actions();
    await render(campaigns(a));
    await click(button("New campaign"));
    await click(button("Instagram · Always on"));
    expect(input(NAME)?.value).toBe("Instagram · Always on");
    await click(button("Create & start"));
    expect(a.saveCampaign).toHaveBeenCalledWith(expect.objectContaining({ name: "Instagram · Always on", source: "instagram", medium: "social", start: true }));
    expect(document.body.textContent).toContain("Instagram · Always on started");
    await click(button("Undo"));
    expect(a.setCampaignStatus).toHaveBeenCalledWith({ campaignId: "c2", status: "draft" });
  });

  it("shows a failed save's ConvexError message and keeps the form open", async () => {
    const a = actions();
    a.saveCampaign.mockRejectedValue(new ConvexError({ code: "invalid", message: "Name is taken" }));
    await render(campaigns(a));
    await click(button("New campaign"));
    await type(input(NAME), "Spa week");
    const [source, medium] = document.querySelectorAll<HTMLInputElement>("input[list]");
    await type(source, "facebook");
    await type(medium, "social");
    await click(button("Save draft"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Name is taken");
    expect(input(NAME)?.value).toBe("Spa week");
  });

  it("starts without asking and offers Undo back to draft with the version it returned", async () => {
    const a = actions();
    a.setCampaignStatus.mockResolvedValueOnce(7).mockResolvedValueOnce(8);
    await render(campaigns(a));
    await click([...document.querySelectorAll("button")].find((el) => el.textContent === "November escape"));
    await click(button("Start"));
    expect(document.body.textContent).not.toContain("Start “November escape”?");
    expect(a.setCampaignStatus).toHaveBeenCalledWith({ campaignId: "c1", status: "active", expectedUpdatedAt: 0 });
    expect(document.body.textContent).toContain("November escape is active");
    await click(button("Undo"));
    expect(a.setCampaignStatus).toHaveBeenNthCalledWith(2, { campaignId: "c1", status: "draft", expectedUpdatedAt: 7 });
  });

  it("still asks before ending a campaign", async () => {
    const a = actions();
    await render(campaigns(a, { ...campaign, status: "active", updatedAt: 41 }));
    await click(button("November escape"));
    await click(button("End"));
    expect(document.body.textContent).toContain("End “November escape”?");
    expect(a.setCampaignStatus).not.toHaveBeenCalled();
    await click(button("End campaign"));
    expect(a.setCampaignStatus).toHaveBeenCalledWith({ campaignId: "c1", status: "ended" });
  });

  it("offers Undo for the version that was just paused", async () => {
    const a = actions();
    a.setCampaignStatus.mockResolvedValueOnce(42).mockResolvedValueOnce(43);
    await render(campaigns(a, { ...campaign, status: "active", updatedAt: 41 }));
    await click(button("November escape"));
    await click(button("Pause"));
    expect(a.setCampaignStatus).toHaveBeenNthCalledWith(1, { campaignId: "c1", status: "paused", expectedUpdatedAt: 41 });
    await click(button("Undo"));
    expect(a.setCampaignStatus).toHaveBeenNthCalledWith(2, { campaignId: "c1", status: "active", expectedUpdatedAt: 42 });
    expect(button("Undo")).toBeUndefined();
  });

  it("opens a link quick start from the first run, prefilled", async () => {
    await render(
      createElement(LinksView, {
        links: [],
        campaigns: [campaign],
        coupons: [],
        properties: [],
        origin: "https://book.example",
        brand: "Auralis",
        today: "2026-11-08",
        campaignsHref: unsafeHref("/c"),
        actions: { saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn().mockResolvedValue({ ok: true, slug: "f" }) },
      }),
    );
    await click([...document.querySelectorAll("button")].find((el) => el.textContent?.includes("Facebook page")));
    expect(document.body.textContent).toContain("New link");
    expect(input("e.g. Facebook · November post")?.value).toBe("Facebook page");
    await click(button("Cancel"));
    expect(document.body.textContent).not.toContain("Discard unsaved changes?");
    expect(input("e.g. Facebook · November post")).toBeNull();
  });
});

describe("change history in the marketing editors", () => {
  const history = vi.fn((id: string) => createElement("p", { "data-testid": "history" }, `History of ${id}`));
  const slot = () => document.querySelector('[data-testid="history"]')?.textContent;
  beforeEach(() => history.mockClear());

  const link = {
    _id: "l1" as Id<"marketingLinks">, _creationTime: 0, slug: "f1", name: "Facebook page", campaignId: campaign._id,
    destination: { kind: "home" }, entry: "link", status: "active", opens: 0, createdAt: 0, updatedAt: 0, updatedByEmail: "a@example.com",
    campaignName: campaign.name, shortUrlPath: "/f1",
  } as LinkRow;
  const rules = {
    _id: "v1" as Id<"couponVersions">, _creationTime: 0, couponId: "k1" as Id<"coupons">, version: 1, benefit: { kind: "percent", percent: 1000 },
    scope: "accommodation", createdAt: 0, createdByEmail: "a@example.com",
  } as CouponDetail["rules"];
  const coupon = {
    _id: "k1" as Id<"coupons">, _creationTime: 0, code: "DCNT-F1-10", status: "draft", currentVersion: 1, used: 0, discountGranted: 0,
    createdAt: 0, updatedAt: 0, updatedByEmail: "a@example.com", rules, versions: [rules], links: [], redemptions: [],
  } as CouponDetail;
  const couponEditor = (patch: { detail?: CouponDetail; isNew: boolean }) =>
    createElement(CouponEditor, {
      ...patch, coupons: patch.detail ? [patch.detail] : [], campaigns: [campaign], properties: [], today: "2026-11-08", listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis",
      actions: { saveCoupon: vi.fn(), setCouponStatus: vi.fn(), testQuote: vi.fn(), saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn(), saveCampaign: vi.fn() }, onCreated: vi.fn(), history,
    });

  it("shows a saved campaign's history, not a new one's", async () => {
    await render(createElement(CampaignsView, { campaigns: [campaign], links: [], coupons: [], today: "2026-11-08", linksHref: unsafeHref("/l"), couponHref: (id) => unsafeHref(`/c/${id}`), actions: actions(), history }));
    await click(button("New campaign"));
    expect(slot()).toBeUndefined();
    await click(button("Cancel"));
    await click([...document.querySelectorAll("button")].find((el) => el.textContent === "November escape"));
    expect(slot()).toBe("History of c1");
  });

  it("shows a saved link's history, not a new one's", async () => {
    await render(
      createElement(LinksView, {
        links: [link], campaigns: [campaign], coupons: [], properties: [], origin: "https://book.example", brand: "Auralis", today: "2026-11-08", campaignsHref: unsafeHref("/c"),
        actions: { saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn().mockResolvedValue({ ok: true, slug: "f" }) }, history,
      }),
    );
    await click(button("New link"));
    expect(slot()).toBeUndefined();
    await click(button("Cancel"));
    await click(button("Facebook page"));
    expect(slot()).toBe("History of l1");
    const share = document.querySelector('[role="group"][aria-label="Published link"]');
    expect(share?.textContent).toContain("Copy");
    expect(share?.textContent).toContain("QR card");
  });

  it("keeps a link row to its name, figures, Copy and QR; the rest opens in the row, empty fields nowhere (88)", async () => {
    await render(createElement(LinksView, {
      links: [{ ...link, placement: "Page button", opens: 1260 }], campaigns: [{ ...campaign, source: "facebook", medium: "social" }], coupons: [], properties: [],
      origin: "https://book.example", brand: "Auralis", today: "2026-11-08", campaignsHref: unsafeHref("/c"),
      actions: { saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn() },
    }));
    const list = () => document.querySelector("#marketing-links-list")!.textContent!;
    for (const shown of ["Facebook page", "1,260"]) expect(list()).toContain(shown);
    for (const gone of ["Coupon", "Entry", "None", "Page button", "facebook · social"]) expect(list()).not.toContain(gone);
    const details = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="Details for /f1"]')];
    await click(details[0]);
    expect(details[0]!.getAttribute("aria-expanded")).toBe("true");
    for (const shown of ["Campaign", "facebook · social", "Entry", "Placement", "Page button"]) expect(list()).toContain(shown);
    expect(list()).not.toContain("Coupon");
  });

  it("says one thing when there are no links, with the create button (344)", async () => {
    await render(createElement(LinksView, {
      links: [], campaigns: [campaign], coupons: [], properties: [], origin: "https://book.example", brand: "Auralis", today: "2026-11-08", campaignsHref: unsafeHref("/c"),
      actions: { saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn() },
    }));
    expect(document.body.textContent).toContain("Make your first short link");
    expect(button("New link")).toBeDefined();
    expect(document.body.textContent).not.toContain("Give each place");
  });

  it("shows a saved coupon's history, not a new one's", async () => {
    await render(couponEditor({ isNew: true }));
    expect(slot()).toBeUndefined();
    await render(couponEditor({ detail: coupon, isNew: false }));
    // History is its own tab on a saved coupon's page, mounted when first opened.
    expect(slot()).toBeUndefined();
    await click(button("History"));
    expect(slot()).toBe("History of k1");
  });

  it("says nothing about versions before a new coupon is saved, and uses a neutral code example", async () => {
    await render(couponEditor({ isNew: true }));
    expect(document.body.textContent).not.toMatch(/version/i);
    const code = document.querySelector<HTMLInputElement>('input[id$="-code"]')!;
    expect(code.placeholder).toBe("e.g. SUMMER15");
    await render(couponEditor({ detail: coupon, isNew: false }));
    expect(document.body.textContent).toContain("No changes");
  });

  it("saves the item kinds and branches a marketer chose", async () => {
    const saveCoupon = vi.fn().mockResolvedValue({ couponId: "k9", version: 1 });
    const scopeOptions = { branches: [{ _id: "b1" as Id<"branches">, name: "Koh Samui" }, { _id: "b2" as Id<"branches">, name: "Phuket" }] };
    await render(createElement(CouponEditor, {
      isNew: true, coupons: [], campaigns: [campaign], properties: [], today: "2026-11-08", listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis", scopeOptions,
      actions: { saveCoupon, setCouponStatus: vi.fn(), testQuote: vi.fn(), saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn(), saveCampaign: vi.fn() }, onCreated: vi.fn(),
    }));
    await type(document.querySelector<HTMLInputElement>('input[id$="-code"]'), "SHOP-10");
    await type(input("e.g. 20"), "10");
    await click(button("Items"));
    const box = (label: string) => [...document.querySelectorAll("label")].find((el) => el.textContent?.startsWith(label))?.querySelector("input");
    await click(box("Services"));
    await click(button("Save as draft"));
    expect(document.body.textContent).toContain("Choose at least one kind of item");
    expect(saveCoupon).not.toHaveBeenCalled();
    await click(box("Services"));
    await click(box("Products"));
    await click(button("Choose branches"));
    await click(box("Phuket"));
    expect(document.body.textContent).toContain("Spa & products");
    await click(button("Save as draft"));
    expect(saveCoupon).toHaveBeenCalledWith(expect.objectContaining({ code: "SHOP-10", scope: "services", eligibleKinds: ["service", "product"], branchIds: ["b2"] }));
  });

  it("offers the branch picker with a single branch, and keeps saved and closed branches visible", async () => {
    const one = { branches: [{ _id: "b1" as Id<"branches">, name: "Koh Samui" }] };
    await render(createElement(CouponEditor, {
      isNew: true, coupons: [], campaigns: [campaign], properties: [], today: "2026-11-08", listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis", scopeOptions: one,
      actions: { saveCoupon: vi.fn(), setCouponStatus: vi.fn(), testQuote: vi.fn(), saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn(), saveCampaign: vi.fn() }, onCreated: vi.fn(),
    }));
    await click(button("Items"));
    expect(document.body.textContent).toContain("Not gift vouchers, packages, fees or custom prices.");
    await click(button("Choose branches"));
    expect(document.body.textContent).toContain("Koh Samui");

    const limited = { ...rules, scope: "services", branchIds: ["b1", "b9"] } as CouponDetail["rules"];
    const saved = { ...coupon, rules: limited, versions: [limited] } as CouponDetail;
    const editor = (scopeOptions: { branches: { _id: Id<"branches">; name: string }[] }) => createElement(CouponEditor, {
      detail: saved, isNew: false, coupons: [saved], campaigns: [campaign], properties: [], today: "2026-11-08", listHref: unsafeHref("/c"), origin: "https://book.example", brand: "Auralis", scopeOptions,
      actions: { saveCoupon: vi.fn(), setCouponStatus: vi.fn(), testQuote: vi.fn(), saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn(), saveCampaign: vi.fn() }, onCreated: vi.fn(),
    });
    const boxes = () => [...document.querySelectorAll("label")].filter((el) => /Koh Samui|Closed branch/.test(el.textContent ?? "")).map((el) => el.querySelector("input")!);
    await render(editor(one));
    expect(boxes().map((box) => box.checked)).toEqual([true, true]);
    expect(document.body.textContent).toContain("Closed branch");
    // Unticking the closed branch removes it from the coupon, and from the list.
    await click(boxes()[1]);
    expect(boxes().map((box) => box.checked)).toEqual([true]);
    expect(document.body.textContent).not.toContain("Closed branch");
  });

  it("flags a paused coupon on Links list, offer-issues filter, and Link editor while keeping edit controls enabled", async () => {
    const liveCoupon = { ...coupon, _id: "k-live" as Id<"coupons">, code: "LIVE-10", status: "active" } as CouponDetail;
    const offCoupon = { ...coupon, _id: "k-off" as Id<"coupons">, code: "SHOP-OFF", status: "paused", rules: { ...rules, scope: "services", eligibleKinds: ["product"] } } as CouponDetail;
    const liveLink = { _id: "l-live" as Id<"marketingLinks">, _creationTime: 0, slug: "stay-post", name: "Stay post", campaignId: campaign._id, couponId: liveCoupon._id, couponCode: liveCoupon.code,
      destination: { kind: "booking" }, entry: "link", status: "active", opens: 5, createdAt: 0, updatedAt: 0, updatedByEmail: "a@example.com",
      campaignName: campaign.name, shortUrlPath: "/stay-post" } as LinkRow;
    const offLink = { _id: "l-off" as Id<"marketingLinks">, _creationTime: 0, slug: "shop-post", name: "Shop post", campaignId: campaign._id, couponId: offCoupon._id, couponCode: offCoupon.code,
      destination: { kind: "booking" }, entry: "link", status: "active", opens: 3, createdAt: 0, updatedAt: 0, updatedByEmail: "a@example.com",
      campaignName: campaign.name, shortUrlPath: "/shop-post" } as LinkRow;
    await render(createElement(LinksView, {
      links: [liveLink, offLink],
      campaigns: [campaign],
      coupons: [liveCoupon, offCoupon],
      properties: [],
      origin: "https://book.example",
      brand: "Auralis",
      today: "2026-11-08",
      campaignsHref: unsafeHref("/admin/marketing/campaigns"),
      actions: { saveLink: vi.fn(), setLinkStatus: vi.fn(), checkSlug: vi.fn() },
    }));
    // Alert callout flags the paused coupon's link, and its cell says so instead of showing the live benefit.
    expect(document.body.textContent).toContain("1 live link suggests an offer guests can’t use");
    expect(document.body.textContent).toContain("Paused, guests see no discount");
    // Filtering to offer issues keeps only that link and drops the live link.
    await click(button("Show it"));
    expect(document.body.textContent).toContain("Shop post");
    expect(document.body.textContent).not.toContain("Stay post");
    // Opening the Link editor shows the warning while keeping the link editable.
    await click(button("Shop post"));
    expect(document.body.textContent).toContain("SHOP-OFF is paused");
    expect(button("Save")?.disabled).toBe(false);
  });

  it("names the items and branches a coupon version covers in its history", () => {
    expect(historyChanges({ after: { eligibleKinds: ["service", "product"], branches: ["Koh Samui"], branchIds: ["b1"] } })).toEqual([
      { field: "eligibleKinds", label: "Items", before: "Not set", after: "Services; Products" },
      { field: "branches", label: "Branches", before: "Not set", after: "Koh Samui" },
    ]);
  });

  it("labels the marketing fields the backend records", () => {
    expect(historyChanges({ before: { benefit: { kind: "percent", percent: 1000 }, maxSaving: 150000 }, after: { benefit: { kind: "fixed", amount: 50000 }, maxSaving: 300000 } })).toEqual([
      { field: "benefit", label: "Discount", before: "10% off", after: "฿500 off" },
      { field: "maxSaving", label: "Maximum saving", before: "฿1,500", after: "฿3,000" },
    ]);
    expect(historyChanges({ before: { destination: { kind: "home" }, medium: "social" }, after: { destination: { kind: "villa", propertySlug: "mossbell" }, medium: "paid_social" } })).toEqual([
      { field: "destination", label: "Opens", before: "Home", after: "Villa page · mossbell" },
      { field: "medium", label: "Medium", before: "social", after: "paid_social" },
    ]);
    // Partner links to the spa menu.
    expect(historyChanges({ after: { destination: { kind: "services" } } })).toEqual([
      { field: "destination", label: "Opens", before: "Not set", after: "Spa menu" },
    ]);
  });
});

describe("marketing link URL filters", () => {
  it("round-trips all filters and defaults invalid or old URLs", () => {
    const params = new URLSearchParams({ status: "draft", q: "Spa & QR", campaign: "j".repeat(32), offerIssues: "1" });
    const filters = readLinkFilters(params);
    expect(filters).toEqual({ tab: "draft", query: "Spa & QR", campaignFilter: "j".repeat(32), offerIssuesOnly: true });
    expect(readLinkFilters(writeLinkFilters(filters))).toEqual(filters);
    expect(readLinkFilters(new URLSearchParams("status=unknown&campaign=bad&offerIssues=true")))
      .toEqual(readLinkFilters(new URLSearchParams()));
  });
});

it("quotes a selected catalog service by identity and blocks an unavailable selection", async () => {
  const testQuote = vi.fn().mockRejectedValue(new Error("Quote service unavailable"));
  const loadMore = vi.fn();
  const more = { id: "later-page" as Id<"services">, name: "Canonical massage", category: "Spa", durationMin: 60 };
  const choice = { id: "first-page" as Id<"services">, name: "First service", category: "Spa", durationMin: 30 };
  const props = {
    testQuote, code: "SPA-10", today: "2026-11-08",
    properties: [{ _id: "villa" as Id<"properties">, slug: "villa", name: "Villa", status: "active" as const, pricePerNight: 50000, currency: "THB", maxGuests: 2, directDiscountPercent: 0 }],
  };
  await render(createElement(TestQuotePanel, { ...props, serviceCatalog: { choices: [choice], loadMore } }));
  await click(button("Load more services"));
  expect(loadMore).toHaveBeenCalledOnce();
  await render(createElement(TestQuotePanel, { ...props, serviceCatalog: { choices: [choice, more] } }));
  await click(button("Add a service"));
  await click(button("Run quote"));
  expect(testQuote).not.toHaveBeenCalled();
  await chooseOption(document.querySelector<HTMLElement>('button[aria-label="Service 1"]')!, `${more.name} · Spa · 60 min`);
  await type(document.querySelector('input[aria-label="Price of service 1"]'), "340");
  await click(button("Run quote"));
  expect(testQuote).toHaveBeenCalledWith(expect.objectContaining({ services: [{ serviceId: more.id, amount: 34000 }] }));
  await render(createElement(TestQuotePanel, { ...props, serviceCatalog: { choices: [choice] } }));
  await click(button("Run quote"));
  expect(testQuote).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("This service is unavailable");
});

it("previews the edited spa rules without requiring a villa and flags earlier results after another edit", async () => {
  const offer = {
    subtotal: 100000, total: 80000, applied: "coupon", couponStatus: "applied",
    discount: 20000, couponDiscount: 20000, directDiscount: 0, allocation: [], capped: false,
  };
  const pending = Promise.withResolvers<typeof offer>();
  const testQuote = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue({
    ...offer, subtotal: 120000, total: 96000, discount: 24000, couponDiscount: 24000,
  });
  const choice = { id: "massage" as Id<"services">, name: "Massage", category: "Spa", durationMin: 60 };
  const rules = { scope: "services" as const, benefit: { kind: "percent" as const, percent: 2000 } };
  const validate = vi.fn().mockReturnValue(true);
  const props = {
    testQuote, code: "NEW-SPA", scope: rules.scope, today: "2026-11-08",
    properties: [], serviceCatalog: { choices: [choice] },
    preview: { key: "20%", rules, validate },
  };
  await render(createElement(TestQuotePanel, props));
  expect(document.body.textContent).toContain("Unsaved rules · preview only");
  expect(document.body.textContent).not.toContain("Choose a villa");
  await click(button("Run quote"));
  expect(document.body.textContent).toContain("Add a service to run this quote.");
  await click(button("Add a service"));
  await chooseOption(document.querySelector<HTMLElement>('button[aria-label="Service 1"]')!, `${choice.name} · Spa · 60 min`);
  await type(document.querySelector('input[aria-label="Price of service 1"]'), "1000");
  await click(button("Run quote"));
  expect(testQuote).toHaveBeenCalledExactlyOnceWith({
    code: "NEW-SPA",
    services: [{ serviceId: choice.id, amount: 100000 }],
    proposed: { couponId: undefined, rules },
  });
  await type(document.querySelector('input[aria-label="Price of service 1"]'), "1200");
  await act(async () => pending.resolve(offer));
  expect(document.body.textContent).toContain("Coupon wins");
  const stale = "Run the quote again with the current inputs and rules.";
  expect(document.body.textContent).toContain(stale);
  await click(button("Run quote"));
  expect(testQuote).toHaveBeenLastCalledWith(expect.objectContaining({ services: [{ serviceId: choice.id, amount: 120000 }] }));
  expect(document.body.textContent).not.toContain(stale);
  await render(createElement(TestQuotePanel, {
    ...props, preview: { key: "30%", rules: { ...rules, benefit: { ...rules.benefit, percent: 3000 } }, validate },
  }));
  expect(document.body.textContent).toContain(stale);
});
