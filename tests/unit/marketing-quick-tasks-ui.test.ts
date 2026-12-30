// @vitest-environment happy-dom
import { unsafeHref } from "@/platform/href";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { ConvexError } from "convex/values";
import { resortTodayIso } from "convex/shared/time";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CampaignsView } from "@/components/admin/marketing/CampaignsView";
import { LinksView } from "@/components/admin/marketing/LinksView";
import { SpendDialog } from "@/components/admin/marketing/SpendDialog";
import { spendChipRange } from "@/components/admin/marketing/spend-chips";
import type { CampaignRow, LinkRow, MarketingActions } from "@/components/admin/marketing/types";

vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));

const campaign = {
  _id: "c1" as Id<"marketingCampaigns">,
  _creationTime: 0,
  name: "Songkran 2027",
  source: "instagram",
  medium: "social",
  status: "active",
  createdAt: 0,
  updatedAt: 5,
  updatedByEmail: "a@example.com",
  linkCount: 1,
  couponCount: 0,
  opens: 12,
  countsCapped: false,
} as CampaignRow;

const liveLink = {
  _id: "l1" as Id<"marketingLinks">, _creationTime: 0, slug: "f1", name: "Facebook page", campaignId: campaign._id,
  destination: { kind: "home" }, entry: "link", status: "active", opens: 40, createdAt: 0, updatedAt: 0, updatedByEmail: "a@example.com",
  campaignName: campaign.name, shortUrlPath: "/f1",
} as LinkRow;
const draftLink = { ...liveLink, _id: "l2" as Id<"marketingLinks">, slug: "spa-week", name: "Spa week poster", status: "draft", opens: 0, shortUrlPath: "/spa-week" } as LinkRow;

const results = {
  from: "2026-10-08", to: "2026-11-06", truncated: false, ready: true, behind: 0,
  campaigns: [{ id: campaign._id, bookings: 3, net: 2700000 }],
  links: [{ id: liveLink._id, bookings: 2, net: 1800000 }],
  coupons: [],
};

let root: Root;
const render = (node: ReactNode) => act(async () => root.render(createElement(ConfirmProvider, null, node)));
const button = (text: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === text);
const labelled = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const type = (el: HTMLInputElement | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
const text = () => document.body.textContent ?? "";
const NAME = 'input[placeholder="e.g. Facebook · November post"]';
/** The column's 30 days for today 2026-11-07, as the Results links name them. */
const DAYS = "preset=last30&from=2026-10-08&to=2026-11-06";

function linkActions() {
  return {
    saveLink: vi.fn<MarketingActions["saveLink"]>().mockResolvedValue("l-new" as Id<"marketingLinks">),
    setLinkStatus: vi.fn<MarketingActions["setLinkStatus"]>().mockResolvedValue(null),
    checkSlug: vi.fn<MarketingActions["checkSlug"]>().mockImplementation(async ({ slug }) => ({ ok: true, slug })),
    saveCampaign: vi.fn<MarketingActions["saveCampaign"]>().mockResolvedValue("c-new" as Id<"marketingCampaigns">),
  };
}
const links = (actions: ReturnType<typeof linkActions>, patch: Partial<Parameters<typeof LinksView>[0]> = {}) =>
  createElement(LinksView, {
    links: [liveLink, draftLink],
    campaigns: [campaign],
    coupons: [],
    properties: [],
    origin: "https://book.example",
    brand: "Auralis",
    today: "2026-11-07",
    campaignsHref: unsafeHref("/admin/marketing/campaigns"),
    actions,
    results,
    ...patch,
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("New link: Create & copy", () => {
  it("asks for a name, shows the slug made from it and keeps the rest under More", async () => {
    await render(links(linkActions()));
    await click(button("New link"));
    await type(document.querySelector<HTMLInputElement>(NAME), "Instagram bio");
    expect(text()).toContain("book.example/instagram-bio");
    // Campaign is the only active one; slug, coupon and entry wait under More.
    expect(text()).toContain("Songkran 2027");
    expect(document.querySelector('input[placeholder="f2"]')).toBeNull();
    expect(button("Create & copy")).toBeDefined();
    expect(button("Save draft")).toBeDefined();
  });

  it("saves it live, copies it and offers Undo back to draft", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    vi.stubGlobal("ClipboardItem", undefined);
    const actions = linkActions();
    await render(links(actions));
    await click(button("New link"));
    await type(document.querySelector<HTMLInputElement>(NAME), "Instagram bio");
    await click(button("Create & copy"));
    expect(actions.saveLink).toHaveBeenCalledWith(expect.objectContaining({ slug: "instagram-bio", name: "Instagram bio", campaignId: "c1", publish: true }));
    // An existing campaign keeps its status.
    expect(actions.saveLink.mock.calls[0][0]).not.toHaveProperty("startCampaign");
    expect(writeText).toHaveBeenCalledWith("https://book.example/instagram-bio");
    expect(text()).toContain("Link live · Copied");
    expect(window.localStorage.getItem("marketing.links.lastCampaign")).toBe("c1");
    await click(button("Undo"));
    expect(actions.setLinkStatus).toHaveBeenCalledWith({ linkId: "l-new", status: "draft", expectedStatus: "active" });
  });

  it("starts a campaign made in the form along with the link, and Undo puts both back", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    vi.stubGlobal("ClipboardItem", undefined);
    const actions = linkActions();
    await render(links(actions, { campaigns: [] }));
    await click(button("New link"));
    await type(document.querySelector<HTMLInputElement>(NAME), "Instagram bio");
    // No campaigns yet: the picker opens on a new one, named after the link.
    expect(document.querySelector<HTMLInputElement>('input[id$="-campaign-new"]')?.value).toBe("Instagram bio");
    await click(button("Create"));
    expect(actions.saveCampaign).toHaveBeenCalledWith({ name: "Instagram bio", source: "instagram", medium: "social" });
    expect(text()).toContain("New draft. Create & copy starts it too.");
    await click(button("Create & copy"));
    expect(actions.saveLink).toHaveBeenCalledWith(expect.objectContaining({ campaignId: "c-new", publish: true, startCampaign: true }));
    expect(text()).toContain("Link and campaign live · Copied");
    await click(button("Undo"));
    expect(actions.setLinkStatus).toHaveBeenCalledWith({ linkId: "l-new", status: "draft", expectedStatus: "active" });
  });

  it("moves a slug that follows the name past used ones: -2 from the list, the next number when the server says so", async () => {
    const actions = linkActions();
    actions.checkSlug.mockImplementation(async ({ slug }) => (slug === "instagram-bio" ? { ok: false, slug, reason: "taken" } : { ok: true, slug }));
    await render(links(actions));
    await click(button("New link"));
    await type(document.querySelector<HTMLInputElement>(NAME), "Spa week");
    expect(text()).toContain("book.example/spa-week-2");
    await type(document.querySelector<HTMLInputElement>(NAME), "Instagram bio");
    expect(text()).toContain("book.example/instagram-bio");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(text()).toContain("book.example/instagram-bio-2");
    expect(text()).not.toContain("Already used");
  });

  it("puts a slug the server refuses on save by the slug field, under More", async () => {
    const actions = linkActions();
    actions.saveLink.mockRejectedValue(new ConvexError({ code: "slug_taken", message: "Slug taken. Choose a different short URL." }));
    await render(links(actions));
    await click(button("New link"));
    await type(document.querySelector<HTMLInputElement>(NAME), "Instagram bio");
    await click(button("Save draft"));
    const slugInput = document.querySelector<HTMLInputElement>('input[placeholder="f2"]');
    expect(slugInput).not.toBeNull();
    expect(document.getElementById(slugInput!.getAttribute("aria-describedby")!)?.textContent).toContain("Slug taken. Choose a different short URL.");
    expect(text()).toContain("Choose another short link.");
  });

  it("has no Publish first in a new link's preview", async () => {
    await render(links(linkActions()));
    await click(button("New link"));
    await click([...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((el) => el.textContent?.startsWith("More")));
    const preview = document.querySelector('section[aria-label="Preview"]');
    expect(preview).not.toBeNull();
    expect(preview?.textContent).not.toContain("Publish first");
  });

  it("keeps the slug once it is typed by hand, and Save draft doesn't publish", async () => {
    const actions = linkActions();
    await render(links(actions));
    await click(button("New link"));
    await type(document.querySelector<HTMLInputElement>(NAME), "Instagram bio");
    await click(button("Edit"));
    await type(document.querySelector<HTMLInputElement>('input[placeholder="f2"]'), "ig");
    await type(document.querySelector<HTMLInputElement>(NAME), "Instagram bio link");
    expect(document.querySelector<HTMLInputElement>('input[placeholder="f2"]')?.value).toBe("ig");
    await click(button("Save draft"));
    expect(actions.saveLink).toHaveBeenCalledOnce();
    expect(actions.saveLink.mock.calls[0][0]).toMatchObject({ slug: "ig", name: "Instagram bio link" });
    expect(actions.saveLink.mock.calls[0][0]).not.toHaveProperty("publish");
    expect(text()).toContain("Saved /ig as a draft");
    expect(button("Undo")).toBeUndefined();
  });

  it("opens straight on the form from ?new=1, once", async () => {
    const started = vi.fn();
    await render(links(linkActions(), { startNew: true, onStartedNew: started }));
    expect(document.querySelector(NAME)).not.toBeNull();
    expect(started).toHaveBeenCalledOnce();
  });
});

describe("Links list", () => {
  it("shows Publish first instead of Copy on a draft", async () => {
    await render(links(linkActions()));
    expect(labelled("Copy book.example/f1")).not.toBeNull();
    expect(labelled("Copy book.example/spa-week")).toBeNull();
    expect(button("Publish /spa-week first")).toBeDefined();
  });

  it("shows 30-day bookings and net, linked to the Dashboard breakdown", async () => {
    await render(links(linkActions()));
    expect(text()).toContain("Bookings · Net · 30 d");
    const cell = document.querySelector<HTMLAnchorElement>(`a[href="/admin/marketing/dashboard?breakdown=link&link=l1&${DAYS}"]`);
    expect(cell?.textContent).toContain("Results for /f1: 2 bookings,");
    // A link without tracked sales still links to its results, at zero.
    expect(document.querySelector(`a[href="/admin/marketing/dashboard?breakdown=link&link=l2&${DAYS}"]`)?.textContent).toContain("0 bookings");
    expect(text()).not.toContain("Partial");
  });

  it("marks figures from a read that stopped early: Partial, at least, and not counted", async () => {
    await render(links(linkActions(), { results: { ...results, truncated: true } }));
    expect(labelled("Why the figures are partial")).not.toBeNull();
    const counted = document.querySelector(`a[href="/admin/marketing/dashboard?breakdown=link&link=l1&${DAYS}"]`);
    expect(counted?.textContent).toContain("Results for /f1: at least ≥2 bookings, at least ·≥฿18,000 net");
    const missing = document.querySelector(`a[href="/admin/marketing/dashboard?breakdown=link&link=l2&${DAYS}"]`);
    expect(missing?.textContent).toContain("—not counted, the read stopped early");
    expect(missing?.textContent).not.toContain("0 bookings");
  });

  it("says a row is not counted yet while past sales are still being added up, never zero", async () => {
    await render(links(linkActions(), { results: { ...results, ready: false, links: [] } }));
    expect(labelled("About these figures")).not.toBeNull();
    const row = document.querySelector(`a[href="/admin/marketing/dashboard?breakdown=link&link=l1&${DAYS}"]`);
    expect(row?.textContent).toContain("—not counted yet");
    expect(row?.textContent).not.toContain("0 bookings");
  });

  it("pauses without asking and offers Undo", async () => {
    const actions = linkActions();
    await render(links(actions));
    await click(document.querySelectorAll<HTMLElement>('[aria-label="More actions for /f1"]')[0]);
    await click(button("Pause"));
    expect(text()).not.toContain("Pause /f1?");
    expect(actions.setLinkStatus).toHaveBeenCalledWith({ linkId: "l1", status: "paused", expectedStatus: "active" });
    expect(text()).toContain("Paused /f1");
    await click(button("Undo"));
    // Only over the pause it reverses, never over a change made since.
    expect(actions.setLinkStatus).toHaveBeenLastCalledWith({ linkId: "l1", status: "active", expectedStatus: "paused" });
  });

  it("still asks before archiving", async () => {
    const actions = linkActions();
    await render(links(actions));
    await click(document.querySelectorAll<HTMLElement>('[aria-label="More actions for /f1"]')[0]);
    await click(button("Archive"));
    expect(text()).toContain("Archive /f1?");
    expect(actions.setLinkStatus).not.toHaveBeenCalled();
  });
});

describe("Campaigns list", () => {
  const view = (onSaveSpend = vi.fn().mockResolvedValue(undefined)) =>
    createElement(CampaignsView, {
      campaigns: [campaign],
      links: [],
      coupons: [],
      today: "2026-11-07",
      linksHref: unsafeHref("/l"),
      couponHref: (id) => unsafeHref(`/c/${id}`),
      actions: { saveCampaign: vi.fn(), setCampaignStatus: vi.fn().mockResolvedValue(6) },
      results,
      onSaveSpend,
    });

  it("links each campaign to its results, and the list to results by campaign", async () => {
    await render(view());
    expect(document.querySelector(`a[href="/admin/marketing/dashboard?breakdown=campaign&campaign=c1&${DAYS}"]`)?.textContent).toContain("3 bookings");
    expect(document.querySelector(`a[href="/admin/marketing/dashboard?breakdown=campaign&${DAYS}"]`)?.textContent).toContain("Results by campaign");
  });

  it("starts a campaign once, however fast Start is tapped", async () => {
    let finish: (value: number) => void = () => {};
    const setCampaignStatus = vi.fn().mockImplementation(() => new Promise<number>((resolve) => (finish = resolve)));
    await render(
      createElement(CampaignsView, {
        campaigns: [{ ...campaign, status: "draft" }],
        links: [],
        coupons: [],
        today: "2026-11-07",
        linksHref: unsafeHref("/l"),
        couponHref: (id) => unsafeHref(`/c/${id}`),
        actions: { saveCampaign: vi.fn(), setCampaignStatus },
        results,
      }),
    );
    await click(button("Songkran 2027"));
    const start = button("Start");
    await act(async () => {
      start?.click();
      start?.click();
    });
    expect(button("Start")?.disabled).toBe(true);
    await click(button("Start"));
    expect(setCampaignStatus).toHaveBeenCalledOnce();
    await act(async () => finish(6));
    expect(text()).toContain("Undo");
  });

  it("adds spend from the row menu with a date chip, and remembers the chip", async () => {
    const onSaveSpend = vi.fn().mockResolvedValue(undefined);
    await render(view(onSaveSpend));
    await click(document.querySelectorAll<HTMLElement>('[aria-label="Actions for Songkran 2027"]')[0]);
    await click(button("Add spend"));
    expect(text()).toContain("Enter what Songkran 2027 cost.");
    await click(button("Last week"));
    await type(document.querySelector<HTMLInputElement>('input[placeholder="12,000"]'), "4500");
    await click(document.querySelector('form [type="submit"]'));
    const week = spendChipRange("lastWeek", resortTodayIso(Date.now()));
    expect(onSaveSpend).toHaveBeenCalledWith(expect.objectContaining({ campaignId: "c1", amount: 450000, ...week }));
    expect(window.localStorage.getItem("marketing.spend.chip")).toBe("lastWeek");
  });
});

describe("Spend dialog chips", () => {
  const NOW = Date.parse("2026-11-09T05:00:00Z"); // Monday in Bangkok
  const dialog = (defaults?: { from?: string; to?: string }) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    return { onSave, node: createElement(SpendDialog, { open: true, onOpenChange: vi.fn(), campaigns: [{ id: campaign._id, name: campaign.name }], defaults, onSave, now: NOW }) };
  };
  const pressed = () => [...document.querySelectorAll('[role="radio"][aria-checked="true"], [aria-pressed="true"], [data-state="on"]')].map((el) => el.textContent?.trim());

  it("starts on the chip this device used last", async () => {
    window.localStorage.setItem("marketing.spend.chip", "yesterday");
    const { onSave, node } = dialog();
    await render(node);
    expect(pressed()).toContain("Yesterday");
    await type(document.querySelector<HTMLInputElement>('input[placeholder="12,000"]'), "900");
    await click(document.querySelector('form [type="submit"]'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-11-08", to: "2026-11-08" }));
  });

  it("keeps Last week picked on a Monday, when Last 7 days covers the same days", async () => {
    const { onSave, node } = dialog();
    await render(node);
    expect(pressed()).toEqual(["This month"]);
    await click(button("Last week"));
    expect(pressed()).toEqual(["Last week"]);
    await type(document.querySelector<HTMLInputElement>('input[placeholder="12,000"]'), "900");
    await click(document.querySelector('form [type="submit"]'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-11-02", to: "2026-11-08" }));
    expect(window.localStorage.getItem("marketing.spend.chip")).toBe("lastWeek");
  });

  it.each([
    ["1 January at 00:10", "2026-12-31T17:10:00Z", null, "Last month", { from: "2026-12-01", to: "2026-12-31" }],
    ["5 January at 23:59", "2027-01-05T16:59:00Z", "thisMonth", "Last month", { from: "2026-12-01", to: "2026-12-31" }],
    ["6 January at 00:00", "2027-01-05T17:00:00Z", "thisMonth", "This month", { from: "2027-01-01", to: "2027-01-06" }],
    // Someone who records by the day or the week stays on it: last month would save the wrong dates.
    ["2 January, Yesterday remembered", "2027-01-02T03:00:00Z", "yesterday", "Yesterday", { from: "2027-01-01", to: "2027-01-01" }],
    ["2 January, Last 7 days remembered", "2027-01-02T03:00:00Z", "last7", "Last 7 days", { from: "2026-12-26", to: "2027-01-01" }],
    ["2 January, Last week remembered", "2027-01-02T03:00:00Z", "lastWeek", "Last week", { from: "2026-12-21", to: "2026-12-27" }],
  ] as const)("starts on last month's bill on days 1 to 5, over This month only: %s", async (_, at, remembered, chip, dates) => {
    if (remembered) window.localStorage.setItem("marketing.spend.chip", remembered);
    const onSave = vi.fn().mockResolvedValue(undefined);
    await render(createElement(SpendDialog, { open: true, onOpenChange: vi.fn(), campaigns: [{ id: campaign._id, name: campaign.name }], onSave, now: Date.parse(at) }));
    expect(pressed()).toEqual([chip]);
    await type(document.querySelector<HTMLInputElement>('input[placeholder="12,000"]'), "900");
    await click(document.querySelector('form [type="submit"]'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining(dates));
    // The days 1 to 5 choice is not the person's habit: the rest of the month starts as before.
    expect(window.localStorage.getItem("marketing.spend.chip")).toBe(chip === "Last month" ? remembered : remembered ?? "thisMonth");
  });

  it("keeps dates it was given, such as the Dashboard's range", async () => {
    window.localStorage.setItem("marketing.spend.chip", "yesterday");
    const { onSave, node } = dialog({ from: "2026-10-08", to: "2026-11-06" });
    await render(node);
    expect(pressed()).toEqual([]);
    await type(document.querySelector<HTMLInputElement>('input[placeholder="12,000"]'), "900");
    await click(document.querySelector('form [type="submit"]'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-10-08", to: "2026-11-06" }));
  });
});
