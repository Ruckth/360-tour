import { describe, expect, it } from "vitest";
import { couponShareHint, couponShareText, insertAtCursor, linksForChannel, shareUrl, sourceMatchesChannel } from "@/components/admin/share/share-text";
import { canDraftMarketing, marketingActionsFor } from "@/components/admin/share/MarketingSearchResults";
import { couponsEndingText, referralsText } from "@/components/admin/share/TodayMarketingLine";

const ORIGIN = "https://book.auralis.example";

describe("what a chat reply or To chase row hands a guest", () => {
  it("sends a coupon as its code and live link, or the code alone", () => {
    expect(couponShareText({ code: "SONGKRAN15", linkSlug: "songkran" }, ORIGIN)).toBe("SONGKRAN15 https://book.auralis.example/songkran");
    expect(couponShareText({ code: "WELCOME500", linkSlug: null }, ORIGIN)).toBe("WELCOME500");
    expect(shareUrl(`${ORIGIN}/`, "ig-bio")).toBe("https://book.auralis.example/ig-bio");
    expect(couponShareHint({ benefit: { kind: "percent", percent: 1500 }, linkSlug: "songkran" })).toBe("15% off · /songkran");
    expect(couponShareHint({ benefit: { kind: "fixed", amount: 50_000 }, linkSlug: null })).toMatch(/500 off · code only$/);
  });

  it("puts this chat's own app first by its campaign source, keeping the order inside each group", () => {
    const links = [{ slug: "a", source: "Facebook" }, { slug: "b", source: "LINE" }, { slug: "c", source: "ig" }, { slug: "d", source: "line" }];
    expect(linksForChannel(links, "line")).toEqual({ mine: [links[1], links[3]], others: [links[0], links[2]] });
    expect(linksForChannel(links, "instagram").mine).toEqual([links[2]]);
    expect(linksForChannel(links, "web").mine).toEqual([]);
    expect(sourceMatchesChannel(" Messenger ", "facebook")).toBe(true);
    expect(sourceMatchesChannel("newsletter", "email")).toBe(true);
  });

  it("inserts at the caret or over the selection, spaced from the words around it", () => {
    expect(insertAtCursor("", "SONGKRAN15", 0, 0)).toEqual({ text: "SONGKRAN15", caret: 10 });
    // Caret after "code:" with no space, then the rest of the sentence.
    expect(insertAtCursor("Use code:at checkout", "SONGKRAN15", 9, 9)).toMatchObject({ text: "Use code: SONGKRAN15 at checkout", caret: 21 });
    expect(insertAtCursor("Hi there ", "LINK", 9, 9)).toMatchObject({ text: "Hi there LINK", caret: 13 });
    expect(insertAtCursor("Replace THIS please", "that", 8, 12)).toEqual({ text: "Replace that please", caret: 12 });
    // A caret past the end (a stale selection) appends.
    expect(insertAtCursor("Hello", "X", 99, 99)).toMatchObject({ text: "Hello X" });
    expect(insertAtCursor("12345", "678", 5, 5, 8)).toBeNull();
    expect(insertAtCursor("12345", "67", 5, 5, 8)).toMatchObject({ text: "12345 67" });
  });
});

describe("sidebar search and Today wording", () => {
  it("offers New coupon and New link only when the typed words ask for them", () => {
    expect(marketingActionsFor("new").map((action) => action.label)).toEqual(["New coupon", "New link"]);
    expect(marketingActionsFor("New Co").map((action) => action.label)).toEqual(["New coupon"]);
    expect(marketingActionsFor("qr").map((action) => action.href)).toEqual(["/admin/marketing/links?new=1"]);
    expect(marketingActionsFor("coupon")[0]?.href).toBe("/admin/marketing/coupons/new");
    expect(marketingActionsFor("songkran")).toEqual([]);
    expect(marketingActionsFor("  ")).toEqual([]);
  });

  it("gives create actions to owners, leads and editors only", () => {
    const access = (marketingRole: Parameters<typeof canDraftMarketing>[0]["marketingRole"], marketing = true) =>
      ({ marketingRole, capabilities: { marketing } }) as Parameters<typeof canDraftMarketing>[0];
    expect(canDraftMarketing(access("admin"))).toBe(true);
    expect(canDraftMarketing(access("manager"))).toBe(true);
    expect(canDraftMarketing(access("marketer"))).toBe(true);
    expect(canDraftMarketing(access("viewer"))).toBe(false);
    expect(canDraftMarketing(access("finance"))).toBe(false);
    expect(canDraftMarketing(access("admin", false))).toBe(false);
  });

  it("words the Today line", () => {
    expect(referralsText(1)).toBe("1 referral to decide");
    expect(referralsText(3)).toBe("3 referrals to decide");
    expect(referralsText(1000, true)).toBe("1000+ referrals to decide");
    expect(couponsEndingText(1)).toBe("1 coupon ends within 2 days");
    expect(couponsEndingText(2)).toBe("2 coupons end within 2 days");
    // Only the newest active coupons were read: at least this many.
    expect(couponsEndingText(1, true)).toBe("1+ coupons end within 2 days");
  });
});
