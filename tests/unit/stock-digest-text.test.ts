import { describe, expect, it } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { digestHasNews, renderStockDigest, type DigestContent, type DigestItem } from "convex/commerce/private/stockDigestText";
import { formatStockQuantity, stockExpiryWindow } from "convex/shared/commerce/stock";
import { itemLotsHref, branchLowStockHref, purchaseStartHref, stockExpiryHref } from "convex/shared/commerce/stockLinks";
import { resortDateLabel } from "convex/shared/time";

const SITE = "https://resort.example";
const link = (path: string) => `${SITE}${path}`;
const MORNING = Date.UTC(2026, 11, 18, 1, 0);
const DAY = 86_400_000;
const variant = (n: number) => `variant${n}` as Id<"productVariants">;
const lot = (n: number) => `lot${n}` as Id<"stockLots">;
const empty = { total: 0, capped: false, items: [] };

function digest(over: Partial<DigestContent> = {}): DigestContent {
  return {
    branchId: "branch1", branchName: "Main", day: "2026-12-18", requestVariantIds: [variant(2), variant(1)],
    expired: { total: 1, capped: false, items: [{ variantId: variant(3), name: "Aloe gel · 100 ml", onHand: 2, lotId: lot(1), lotCode: "L-EXP", expiresAt: MORNING - DAY }] },
    out: { total: 1, capped: false, items: [{ variantId: variant(2), name: "Beach towel · Blue", onHand: -2, reorderPoint: 1 }] },
    low: { total: 12, capped: false, items: [{ variantId: variant(1), name: "Massage oil · Lavender", sku: "OIL-L", onHand: 1_500, reorderPoint: 2_000, stockUnit: "ml", packed: true }] },
    expiring: { total: 1, capped: false, items: [{ variantId: variant(3), name: "Aloe gel · 100 ml", onHand: 4, lotId: lot(2), lotCode: "L-SOON", expiresAt: MORNING + 3 * DAY }] },
    untracked: empty,
    ...over,
  };
}

describe("renderStockDigest", () => {
  it("writes the subject and the LINE message", () => {
    const { subject, line } = renderStockDigest(digest(), link);
    expect(subject).toMatchInlineSnapshot(`"Main stock, 18 Dec: 1 expired · 1 out · 12 low · 1 expiring soon"`);
    expect(line).toMatchInlineSnapshot(`
      "Morning stock report · Main · Fri 18 Dec 2026

      Expired: take off the shelf (1)
      • Aloe gel · 100 ml: lot L-EXP · 2 on hand · expired Thu 17 Dec (yesterday)
      All at Main: https://resort.example/admin/stock/expansion?view=lots&expiry=expired&branch=branch1&openExternalBrowser=1

      Out of stock: reorder now (1)
      • Beach towel · Blue: below zero (−2) · count it · reorder point 1
      All at Main: https://resort.example/admin/stock/balances?view=low-stock&branch=branch1&openExternalBrowser=1

      Low: reorder soon (12)
      • Massage oil · Lavender (OIL-L): 1,500 ml on hand · reorder point 2,000 ml
      And 11 more.
      All at Main: https://resort.example/admin/stock/balances?view=low-stock&branch=branch1&openExternalBrowser=1
      Start a purchase request for the 2 most urgent items: https://resort.example/admin/stock/purchasing?tab=requests&new=1&variants=variant2%2Cvariant1&branch=branch1&openExternalBrowser=1

      Expiring within 7 days: use first (1)
      • Aloe gel · 100 ml: lot L-SOON · 4 on hand · expires Mon 21 Dec (in 3 days)
      All at Main: https://resort.example/admin/stock/expansion?view=lots&expiry=week&branch=branch1&openExternalBrowser=1"
    `);
  });

  it("links section headings to their view, lot lines to their own lots, and the rest of a long section", () => {
    const html = renderStockDigest(digest(), link).html("request");
    expect(html).toContain('<h2 style="margin: 0 0 4px;">Morning stock report · Main</h2>');
    expect(html).toContain('<a href="https://resort.example/admin/stock/balances?view=low-stock&amp;branch=branch1">Low: reorder soon (12)</a>');
    expect(html).toContain('<a href="https://resort.example/admin/stock/balances?view=low-stock&amp;branch=branch1">And 11 more: open all 12 →</a>');
    expect(html).toContain('<li><a href="https://resort.example/admin/stock/expansion?view=lots&amp;variantId=variant3&amp;lotId=lot1&amp;branch=branch1">Aloe gel · 100 ml</a>: lot L-EXP');
    // A reorder line has no page of its own.
    expect(html).toContain("<li>Massage oil · Lavender (OIL-L): 1,500 ml on hand · reorder point 2,000 ml</li>");
    expect(html).toContain("Start a purchase request for the 2 most urgent items →</a>");
    expect(html).toContain("The owner can turn this report off in Stock settings.");
  });

  it("gives each reader the link to start buying that they may use", () => {
    const content = renderStockDigest(digest(), link);
    const start = (tab: string) => `https://resort.example/admin/stock/purchasing?tab=${tab}&amp;new=1&amp;variants=variant2%2Cvariant1&amp;branch=branch1`;
    expect(content.html("request")).toContain(`<a href="${start("requests")}">Start a purchase request for the 2 most urgent items →</a>`);
    expect(content.html("order")).toContain(`<a href="${start("orders")}">Start a purchase order for the 2 most urgent items →</a>`);
    expect(content.html()).not.toContain("Start a purchase");
    // When the link holds every out and low item, it says so.
    const all = renderStockDigest(digest({ low: { ...digest().low, total: 1 } }), link).html("request");
    expect(all).toContain("Start a purchase request for these 2 items →");
    const one = renderStockDigest(digest({ low: empty, requestVariantIds: [variant(2)] }), link).html("order");
    expect(one).toContain("Start a purchase order for this item →");
  });

  it("goes unlinked without a site address", () => {
    const content = renderStockDigest(digest(), () => undefined);
    const [html, line] = [content.html("request"), content.line];
    expect(html).not.toContain("<a ");
    expect(line).not.toContain("http");
    expect(line).not.toContain("All at Main");
  });

  it("fits LINE's 5,000 characters by dropping item lines, never a heading or a link", () => {
    const item = (n: number): DigestItem => ({ variantId: variant(n), name: `${"Very long product name ".repeat(8)}${n}`, onHand: 1, reorderPoint: 5 });
    const section = (from: number) => ({ total: 40, capped: false, items: Array.from({ length: 10 }, (_, index) => item(from + index)) });
    const long = digest({ out: section(0), low: section(100), untracked: { total: 3, capped: false, items: [{ variantId: variant(9), name: "Body lotion", onHand: 3, lotId: lot(9) }] } });
    const content = renderStockDigest(long, link);
    const [line, html] = [content.line, content.html("request")];
    expect(line.length).toBeLessThanOrEqual(5_000);
    // Not everyone on the staff LINE gets the email, and some days nobody does.
    expect(line.endsWith("\n\nSome lines were left out; open a section's link for the full list.")).toBe(true);
    for (const heading of ["Expired: take off the shelf (1)", "Out of stock: reorder now (40)", "Low: reorder soon (40)", "Expiring within 7 days: use first (1)", "Returned before lot tracking (3)"]) {
      expect(line).toContain(heading);
    }
    expect(line.match(/^All at Main: /gm)).toHaveLength(5);
    expect(line).toContain("Start a purchase request for the 2 most urgent items: ");
    // "And N more" counts what LINE left out; the email keeps every line.
    const outShown = line.split("Out of stock")[1]!.split("Low: reorder soon")[0]!.match(/^• /gm)?.length ?? 0;
    expect(line).toContain(`And ${40 - outShown} more.`);
    expect(outShown).toBeLessThan(10);
    expect(html.match(/<li>/g)).toHaveLength(23);
    // A short digest isn't cut; without a site there are no links to point to.
    expect(renderStockDigest(digest(), link).line).not.toContain("Some lines were left out");
    const longer = (from: number) => ({ ...section(from), items: section(from).items.map((row) => ({ ...row, name: `${row.name} ${"extra words ".repeat(10)}` })) });
    const unlinked = renderStockDigest(digest({ out: longer(0), low: longer(100) }), () => undefined).line;
    expect(unlinked.length).toBeLessThanOrEqual(5_000);
    expect(unlinked.endsWith("\n\nSome lines were left out.")).toBe(true);
  });

  it("lists stock returned before lot tracking, but only expired, out, low and expiring lots are news", () => {
    const untracked = { total: 1, capped: false, items: [{ variantId: variant(9), name: "Body lotion · 250 ml", onHand: 3, lotId: lot(9) }] };
    const onlyUntracked = { expired: empty, out: empty, low: empty, expiring: empty, untracked };
    expect(digestHasNews(onlyUntracked)).toBe(false);
    expect(digestHasNews({ ...onlyUntracked, low: digest().low })).toBe(true);
    const { subject, line } = renderStockDigest(digest({ untracked }), link);
    expect(subject).not.toContain("untracked");
    expect(line).toContain("• Body lotion · 250 ml: returned before lot tracking · 3 on hand · write off or count into a lot");
  });

  it("says a capped count with a plus", () => {
    const content = renderStockDigest(digest({ expired: { ...digest().expired, total: 100, capped: true } }), link);
    const [subject, html] = [content.subject, content.html()];
    expect(subject).toBe("Main stock, 18 Dec: 100+ expired · 1 out · 12 low · 1 expiring soon");
    expect(html).toContain("And 99+ more: open all 100+ →");
  });
});

describe("stock links and words", () => {
  it("names the branch on every link", () => {
    expect(branchLowStockHref("b1")).toBe("/admin/stock/balances?view=low-stock&branch=b1");
    expect(stockExpiryHref("week", "b1")).toBe("/admin/stock/expansion?view=lots&expiry=week&branch=b1");
    expect(itemLotsHref("v1", "b1", "l1")).toBe("/admin/stock/expansion?view=lots&variantId=v1&lotId=l1&branch=b1");
    expect(purchaseStartHref("request", ["v1", "v2"], "b1")).toBe("/admin/stock/purchasing?tab=requests&new=1&variants=v1%2Cv2&branch=b1");
    expect(purchaseStartHref("order", ["v1"], "b1")).toBe("/admin/stock/purchasing?tab=orders&new=1&variants=v1&branch=b1");
  });

  it("reads an expiry window from a link", () => {
    expect(stockExpiryWindow("expired")).toBe("expired");
    expect(stockExpiryWindow("soon")).toBeNull();
    expect(stockExpiryWindow(null)).toBeNull();
  });

  it("gives quantities their unit as purchasing does", () => {
    expect(formatStockQuantity(1_500, { stockUnit: "ml" })).toBe("1,500 ml");
    expect(formatStockQuantity(1, { packed: true })).toBe("1 unit");
    expect(formatStockQuantity(12, { packed: true })).toBe("12 units");
    expect(formatStockQuantity(12, {})).toBe("12");
    expect(formatStockQuantity(12, {}, { word: true })).toBe("12 units");
  });

  it("writes a resort date", () => {
    expect(resortDateLabel("2026-12-05")).toBe("5 Dec 2026");
    expect(resortDateLabel("2026-12-21", { weekday: true, year: false })).toBe("Mon 21 Dec");
    expect(resortDateLabel("2026-12-18", { weekday: true })).toBe("Fri 18 Dec 2026");
    // Fixed names, not the host's locale data (which may say "Sept").
    expect(resortDateLabel("2027-09-05", { weekday: true })).toBe("Sun 5 Sep 2027");
  });
});
