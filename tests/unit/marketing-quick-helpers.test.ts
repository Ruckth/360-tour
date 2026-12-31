import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { copyWhenSaved, defaultCampaignId, fallbackSlug, freeSlug, guessChannel, numberedSlug, settleWithin, slugFromName } from "@/components/admin/marketing/link-quick";
import { cachedListResults, clearListResultsCache, LIST_RESULTS_TTL_MS, sharedListResults } from "@/components/admin/marketing/list-results-cache";
import { presetRange } from "@/components/admin/marketing/dashboard/report-model";
import { chipFor, spendChipRange } from "@/components/admin/marketing/spend-chips";
import { figuresFor, resultsHref } from "@/components/admin/marketing/ListResults";
import type { LinkRow, CampaignOption } from "@/components/admin/marketing/types";

const option = (id: string, status: CampaignOption["status"]): CampaignOption => ({ _id: id as Id<"marketingCampaigns">, name: id, status });

describe("slug from the link's name", () => {
  it("makes a lower-case dashed slug, without accents or punctuation", () => {
    expect(slugFromName("Instagram · Bio")).toBe("instagram-bio");
    expect(slugFromName("  Résidence Été 2027! ")).toBe("residence-ete-2027");
  });

  it("stays within 32 characters, cut at a dash", () => {
    const slug = slugFromName("Facebook · November escape boosted post for families");
    expect(slug).toBe("facebook-november-escape-boosted");
    expect(slug.length).toBeLessThanOrEqual(32);
    expect(slugFromName("x".repeat(40))).toBe("x".repeat(32));
  });

  it("gives nothing for a name it can't spell, so the form keeps its fallback", () => {
    expect(slugFromName("โปรสงกรานต์")).toBe("");
    expect(fallbackSlug(() => 0)).toBe("link-aaaa");
    expect(fallbackSlug()).toMatch(/^link-[a-z2-9]{4}$/);
  });
});

describe("numbered slugs, for a name whose slug is used", () => {
  it("adds -2, -3 … and still fits 32 characters", () => {
    expect(numberedSlug("spa-week", 1)).toBe("spa-week");
    expect(numberedSlug("spa-week", 2)).toBe("spa-week-2");
    const long = "facebook-november-escape-boosted";
    expect(numberedSlug(long, 12)).toBe("facebook-november-escape-boos-12");
    expect(numberedSlug(long, 12).length).toBe(32);
    expect(numberedSlug("facebook-november-escape-b-xxxxx", 2)).toBe("facebook-november-escape-b-xxx-2");
    // No double dash where the cut lands on one.
    expect(numberedSlug("aaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bb", 2)).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaa-2");
  });

  it("takes the first one free, and gives the base back when none is", () => {
    const used = new Set(["ig-bio", "ig-bio-2"]);
    expect(freeSlug("ig-bio", (slug) => used.has(slug))).toBe("ig-bio-3");
    expect(freeSlug("fb", (slug) => used.has(slug))).toBe("fb");
    expect(freeSlug("all", () => true)).toBe("all");
  });
});

describe("campaign a new link starts with", () => {
  const made = (campaignId: string, createdAt: number, affiliate = false) => ({ campaignId, createdAt, ...(affiliate ? { affiliateId: "p" } : {}) }) as unknown as LinkRow;

  it("uses the one this device used last while it is still active, never a paused or ended one (89)", () => {
    expect(defaultCampaignId([option("a", "active"), option("b", "active")], "b", [made("a", 9)])).toBe("b");
    expect(defaultCampaignId([option("a", "active"), option("b", "paused")], "b", [])).toBe("a");
    expect(defaultCampaignId([option("a", "paused")], "a", [made("a", 1)])).toBe("");
  });

  it("else takes the active campaign of the newest link staff made", () => {
    const campaigns = [option("a", "active"), option("b", "active"), option("c", "ended"), option("p", "active")];
    expect(defaultCampaignId(campaigns, null, [made("a", 1), made("b", 3), made("c", 5), made("p", 7, true)])).toBe("b");
    expect(defaultCampaignId(campaigns, "c", [made("a", 4), made("b", 3)])).toBe("a");
  });

  it("falls back to the only active campaign, else none", () => {
    expect(defaultCampaignId([option("a", "active"), option("b", "ended")], "b")).toBe("a");
    expect(defaultCampaignId([option("a", "active"), option("b", "archived")], null)).toBe("a");
    expect(defaultCampaignId([option("a", "active"), option("b", "active")], "gone")).toBe("");
    expect(defaultCampaignId([], null)).toBe("");
  });
});

describe("what a campaign made from the link form reports as", () => {
  const other = { source: "other", medium: "referral" };
  it("reads the channel from the link's name", () => {
    expect(guessChannel("Instagram bio", other)).toEqual({ source: "instagram", medium: "social" });
    expect(guessChannel("LINE rich menu", other)).toEqual({ source: "line", medium: "messaging" });
    expect(guessChannel("Google Maps profile", other)).toEqual({ source: "google", medium: "organic" });
    expect(guessChannel("Lamai café poster", other)).toEqual({ source: "print", medium: "qr" });
  });

  it("doesn't match a channel inside another word", () => {
    expect(guessChannel("Online ad", other)).toEqual(other);
    expect(guessChannel("Spa week", other)).toEqual(other);
  });
});

describe("copying a link once it is saved", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("writes the text after the save, and not when the save fails", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.stubGlobal("ClipboardItem", undefined);
    await expect(copyWhenSaved("https://book.example/ig", Promise.resolve("l1"))).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://book.example/ig");

    writeText.mockClear();
    await expect(copyWhenSaved("https://book.example/ig", Promise.reject(new Error("taken")))).resolves.toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("starts a promised clipboard item at once where the browser has one", async () => {
    const items: unknown[] = [];
    class Item {
      constructor(readonly data: Record<string, Promise<Blob>>) {
        items.push(data);
      }
    }
    const write = vi.fn(async ([item]: Item[]) => {
      await item.data["text/plain"];
    });
    vi.stubGlobal("navigator", { clipboard: { write, writeText: vi.fn() } });
    vi.stubGlobal("ClipboardItem", Item);
    let finish!: (id: string) => void;
    const saved = new Promise<string>((resolve) => (finish = resolve));
    const copied = copyWhenSaved("https://book.example/ig", saved);
    // Called inside the click, before the save has finished.
    expect(write).toHaveBeenCalledOnce();
    finish("l1");
    await expect(copied).resolves.toBe(true);
    expect(items).toHaveLength(1);
  });

  it("writes plainly after the save when the browser holds the promised item", async () => {
    vi.useFakeTimers();
    try {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { write: vi.fn(() => new Promise(() => {})), writeText } });
      vi.stubGlobal("ClipboardItem", class { constructor(readonly data: unknown) {} });
      const copied = copyWhenSaved("https://book.example/ig", Promise.resolve("l1"));
      await vi.advanceTimersByTimeAsync(1000);
      await expect(copied).resolves.toBe(true);
      expect(writeText).toHaveBeenCalledWith("https://book.example/ig");
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up waiting on a clipboard that never answers", async () => {
    vi.useFakeTimers();
    try {
      const waiting = settleWithin(new Promise<boolean>(() => {}), 2000, false);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(waiting).resolves.toBe(false);
      await expect(settleWithin(Promise.resolve(true), 2000, false)).resolves.toBe(true);
      await expect(settleWithin(Promise.reject(new Error("denied")), 2000, false)).resolves.toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when there is no clipboard", async () => {
    vi.stubGlobal("navigator", {});
    await expect(copyWhenSaved("x", Promise.resolve())).resolves.toBe(false);
  });
});

describe("spend date chips", () => {
  it("covers yesterday, the last 7 days, last Monday to Sunday and this month so far", () => {
    // 2026-11-09 is a Monday.
    expect(spendChipRange("yesterday", "2026-11-09")).toEqual({ from: "2026-11-08", to: "2026-11-08" });
    expect(spendChipRange("last7", "2026-11-09")).toEqual({ from: "2026-11-02", to: "2026-11-08" });
    expect(spendChipRange("lastWeek", "2026-11-09")).toEqual({ from: "2026-11-02", to: "2026-11-08" });
    expect(spendChipRange("thisMonth", "2026-11-09")).toEqual({ from: "2026-11-01", to: "2026-11-09" });
    // On a Sunday, last week is the one before the current Monday-to-Sunday week.
    expect(spendChipRange("lastWeek", "2026-11-08")).toEqual({ from: "2026-10-26", to: "2026-11-01" });
    // Across a year end.
    expect(spendChipRange("lastWeek", "2027-01-01")).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(spendChipRange("lastMonth", "2027-01-01")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(spendChipRange("lastMonth", "2027-03-31")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
  });

  it("names the chip that matches the dates, first match wins", () => {
    expect(chipFor("2026-11-01", "2026-11-08", "2026-11-08")).toBe("thisMonth");
    expect(chipFor("2026-11-02", "2026-11-08", "2026-11-09")).toBe("last7");
    expect(chipFor("2026-11-03", "2026-11-05", "2026-11-09")).toBe("");
  });
});

describe("results link and figures", () => {
  it("links to the Dashboard breakdown on the column's own 30 Bangkok days, on one campaign or link when given", () => {
    const days = "preset=last30&from=2026-10-10&to=2026-11-08";
    expect(resultsHref("campaign", "2026-11-09", "c1")).toBe(`/admin/marketing/dashboard?breakdown=campaign&campaign=c1&${days}`);
    expect(resultsHref("link", "2026-11-09", "l1")).toBe(`/admin/marketing/dashboard?breakdown=link&link=l1&${days}`);
    expect(resultsHref("campaign", "2026-11-09")).toBe(`/admin/marketing/dashboard?breakdown=campaign&${days}`);
    // The Dashboard's own Last 30 days, so it opens with that preset chosen.
    expect(presetRange("last30", "2026-11-09")).toEqual({ from: "2026-10-10", to: "2026-11-08" });
  });

  it("reads a row with no tracked sales as zero, and passes loading and failure through", () => {
    const results = {
      from: "2026-10-08", to: "2026-11-06", truncated: false, ready: true, behind: 0,
      campaigns: [{ id: "c1" as Id<"marketingCampaigns">, bookings: 2, net: 1800000 }],
      links: [],
      coupons: [],
    };
    expect(figuresFor(results, "campaign", "c1")).toEqual({ bookings: 2, net: 1800000, atLeast: false });
    expect(figuresFor(results, "link", "l9")).toEqual({ bookings: 0, net: 0, atLeast: false });
    expect(figuresFor(undefined, "link", "l9")).toBeUndefined();
    expect(figuresFor(null, "link", "l9")).toBeNull();
  });

  it("after a read that stopped early: counted rows are lower bounds, missing rows unknown, never zero", () => {
    const results = {
      from: "2026-10-08", to: "2026-11-06", truncated: true, ready: true, behind: 0,
      campaigns: [{ id: "c1" as Id<"marketingCampaigns">, bookings: 2, net: 1800000 }],
      links: [],
      coupons: [],
    };
    expect(figuresFor(results, "campaign", "c1")).toEqual({ bookings: 2, net: 1800000, atLeast: true });
    expect(figuresFor(results, "link", "l9")).toBe("unknown");
  });
});

describe("shared list figures", () => {
  afterEach(() => clearListResultsCache());
  const figures = { from: "2026-10-10", to: "2026-11-08", truncated: false, ready: true, behind: 0, campaigns: [], links: [], coupons: [] };

  it("reads once per person and range for five minutes, then again", async () => {
    const read = vi.fn(() => Promise.resolve(figures));
    const at = 1_000_000;
    expect(await sharedListResults("a@x|2026-10-10|2026-11-08", read, at)).toBe(figures);
    expect(await sharedListResults("a@x|2026-10-10|2026-11-08", read, at + LIST_RESULTS_TTL_MS - 1)).toBe(figures);
    expect(cachedListResults("a@x|2026-10-10|2026-11-08", at + 1)).toBe(figures);
    expect(read).toHaveBeenCalledTimes(1);
    await sharedListResults("b@x|2026-10-10|2026-11-08", read, at);
    expect(read).toHaveBeenCalledTimes(2);
    expect(cachedListResults("a@x|2026-10-10|2026-11-08", at + LIST_RESULTS_TTL_MS)).toBeUndefined();
    await sharedListResults("a@x|2026-10-10|2026-11-08", read, at + LIST_RESULTS_TTL_MS);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("forgets a failed read, so the next visit tries again", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(figures);
    await expect(sharedListResults("k", read, 1)).rejects.toThrow("offline");
    expect(await sharedListResults("k", read, 2)).toBe(figures);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
