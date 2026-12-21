import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { copyWhenSaved, defaultCampaignId, fallbackSlug, guessChannel, settleWithin, slugFromName } from "@/components/admin/marketing/link-quick";
import { chipFor, spendChipRange } from "@/components/admin/marketing/spend-chips";
import { figuresFor, resultsHref } from "@/components/admin/marketing/ListResults";
import type { CampaignOption } from "@/components/admin/marketing/types";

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

describe("campaign a new link starts with", () => {
  it("uses the one this device used last while it is still open", () => {
    expect(defaultCampaignId([option("a", "active"), option("b", "paused")], "b")).toBe("b");
    expect(defaultCampaignId([option("a", "active"), option("b", "draft")], "b")).toBe("b");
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
  });

  it("names the chip that matches the dates, first match wins", () => {
    expect(chipFor("2026-11-01", "2026-11-08", "2026-11-08")).toBe("thisMonth");
    expect(chipFor("2026-11-02", "2026-11-08", "2026-11-09")).toBe("last7");
    expect(chipFor("2026-11-03", "2026-11-05", "2026-11-09")).toBe("");
  });
});

describe("results link and figures", () => {
  it("links to the Dashboard breakdown, on one campaign or link when given", () => {
    expect(resultsHref("campaign", "c1")).toBe("/admin/marketing/dashboard?breakdown=campaign&campaign=c1&preset=last30");
    expect(resultsHref("link", "l1")).toBe("/admin/marketing/dashboard?breakdown=link&link=l1&preset=last30");
    expect(resultsHref("campaign")).toBe("/admin/marketing/dashboard?breakdown=campaign&preset=last30");
  });

  it("reads a row with no tracked sales as zero, and passes loading and failure through", () => {
    const results = {
      from: "2026-10-08", to: "2026-11-06", truncated: false,
      campaigns: [{ id: "c1" as Id<"marketingCampaigns">, bookings: 2, net: 1800000 }],
      links: [],
    };
    expect(figuresFor(results, "campaign", "c1")).toEqual({ id: "c1", bookings: 2, net: 1800000 });
    expect(figuresFor(results, "link", "l9")).toEqual({ bookings: 0, net: 0 });
    expect(figuresFor(undefined, "link", "l9")).toBeUndefined();
    expect(figuresFor(null, "link", "l9")).toBeNull();
  });
});
