import { describe, expect, it } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import {
  countItemHref, countsToReviewHref, deliveriesDueHref, expiredLotsHref, heldDeliveriesHref, itemActivityHref, jobCount, lowStockHref,
  movementHref, newTransferHref, readStockJobParams, receiveItemHref, receiveOrderHref, recountHref, requestsToApproveHref,
  requestsToOrderHref, transfersArrivingHref, writeOffItemHref,
} from "@/components/stock/job-links";

const variant = "v1" as Id<"productVariants">;

describe("Stock job links", () => {
  it.each([
    ["items to recount", recountHref(), "/admin/stock/balances?view=recount&job=count"],
    ["low on stock", lowStockHref(), "/admin/stock/balances?view=low-stock"],
    ["count one item", countItemHref(variant), "/admin/stock/balances?countVariantId=v1"],
    ["receive one item", receiveItemHref(variant), "/admin/stock/balances?receiveVariantId=v1"],
    ["write off one item", writeOffItemHref(variant), "/admin/stock/balances?writeOffVariantId=v1"],
    ["expired lots", expiredLotsHref(), "/admin/stock/balances?job=expired"],
    ["one count to review", countsToReviewHref("s1" as Id<"stockCountSessions">), "/admin/stock/counts/s1"],
    ["counts to review", countsToReviewHref(), "/admin/stock/counts"],
    ["deliveries due", deliveriesDueHref(), "/admin/stock/purchasing?tab=orders&orderFilter=due"],
    ["receive one order", receiveOrderHref("o1" as Id<"purchaseOrders">), "/admin/stock/purchasing/orders/o1?receive=1"],
    ["requests to approve", requestsToApproveHref(), "/admin/stock/purchasing?tab=requests&requestFilter=awaiting_approval"],
    ["requests to order", requestsToOrderHref(), "/admin/stock/purchasing?tab=requests&requestFilter=approved"],
    ["held deliveries", heldDeliveriesHref(), "/admin/stock/purchasing?tab=holds&holdStatus=open"],
    ["transfers arriving", transfersArrivingHref(), "/admin/stock/expansion?view=transfers&direction=destination&status=inTransit"],
    ["one transfer arriving", transfersArrivingHref("t1" as Id<"stockTransfers">), "/admin/stock/expansion?view=transfers&direction=destination&status=inTransit&transferId=t1"],
    ["new transfer", newTransferHref(variant), "/admin/stock/expansion?view=transfers&newTransferVariantId=v1"],
    ["one item's movements", itemActivityHref(variant), "/admin/stock/activity?variantId=v1"],
    ["one movement", movementHref("m1" as Id<"stockMovements">), "/admin/stock/activity?movementId=m1"],
  ])("%s", (_job, href, url) => expect(href).toBe(url));
});

describe("one-shot params", () => {
  const read = (href: string) => readStockJobParams(new URLSearchParams(href.split("?")[1]));
  const none = { job: null, writeOffVariantId: null, newTransferVariantId: null };

  it("reads what the links write", () => {
    expect(read(recountHref())).toEqual({ ...none, job: "count" });
    expect(read(expiredLotsHref())).toEqual({ ...none, job: "expired" });
    expect(read(writeOffItemHref(variant))).toEqual({ ...none, writeOffVariantId: "v1" });
    expect(read(newTransferHref(variant))).toEqual({ ...none, newTransferVariantId: "v1" });
  });

  it("ignores missing, unknown and malformed values", () => {
    expect(read("")).toEqual(none);
    expect(read("?job=delete&writeOffVariantId=&newTransferVariantId=a%2Fb")).toEqual(none);
    expect(read(`?job=&writeOffVariantId=%3Cscript%3E&newTransferVariantId=${"a".repeat(65)}`)).toEqual(none);
  });
});

it("shows 9+ past the cap, keeping the number that picks the plural", () => {
  expect(jobCount({ count: 1, more: false })).toEqual({ count: 1, total: "1" });
  expect(jobCount({ count: 9, more: true })).toEqual({ count: 9, total: "9+" });
});
