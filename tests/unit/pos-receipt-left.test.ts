import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ReceiptLeft } from "@/components/checkout/ReceiptLeft";

const day = Date.parse("2027-12-23T17:00:00Z");
const drawn = (props: Parameters<typeof ReceiptLeft>[0]) => renderToStaticMarkup(createElement(ReceiptLeft, props));

it("says what is left with the used part filled, on a voucher and on a package", () => {
  const html = drawn({
    tenders: [{ _id: "p1", voucherId: "v1" as never, amount: 100000, codeMask: "GV-••••-6ADM", left: { amount: 50000, of: 150000, expiresAt: day } }],
    packages: [{ name: "Five massages", left: 3, total: 5, expiresAt: day }],
  });
  expect(html).toContain("Voucher GV-••••-6ADM: ฿500 left, use by 23 Dec 2027");
  expect(html).toContain("width:67%");
  expect(html).toContain("Five massages: 3 of 5 sessions left, use by 23 Dec 2027");
  expect(html).toContain("●●○○○");
});

it("draws nothing for a tender with no balance to show", () => {
  expect(drawn({ tenders: [{ _id: "p1", voucherId: "v1" as never, amount: 100000 }] })).toBe("");
});
