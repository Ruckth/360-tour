// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paperMessage } from "@/components/admin/customer-visit/papers/SendPaper";
import { GuestPaper, type GuestPaperView } from "@/components/receipt/GuestPaper";
import { PaperDocument, type PaperContent } from "@/components/receipt/PaperDocument";
import { hasTaxId, lineNotes, methodWords, paperDay, paperMoney, paperTaxId, unitOf } from "@/components/receipt/paper-words";
import { paperPrintCss } from "@/components/receipt/print-paper";
import { paperTotalsOf, type PaperLine } from "../../convex/shared/papers";
import { TAX_ID } from "../../convex/testing/papers.test-support";

const line = (patch: Partial<PaperLine> = {}): PaperLine => ({ name: "Thai massage", qty: 1, unitPrice: 107_000, amount: 107_000, vatProfile: "standard", vatBase: patch.amount ?? 107_000, ...patch });
const paper = (patch: Partial<PaperContent> = {}): PaperContent => {
  const lines = patch.lines ?? [line()];
  return {
    kind: "receipt", number: "R-000418", status: "issued", at: Date.parse("2026-12-23T18:30:00Z"), by: "Narin", dueDate: null, currency: "THB", language: "both",
    seller: { legalName: "Auralis Cove Co., Ltd.", taxId: TAX_ID, branchCode: "00000", address: "1 Sample Road" }, buyer: { name: "Lin Zhao" }, lines, totals: paperTotalsOf(lines),
    tenders: [{ method: "cash", amount: paperTotalsOf(lines).total }], paidAt: null, replacesNumber: null, receiptNumber: null, fromRecord: null, billState: null, correction: null, refunded: 0, left: null, reason: null, payNote: null, footer: null, ...patch,
  };
};
const LOCALES = ["de", "en", "es", "fr", "hi", "it", "ja", "ko", "ru", "th", "zh-CN"] as const;
const guest = vi.hoisted(() => ({ content: undefined as unknown, asked: [] as unknown[] }));
vi.mock("convex/react", () => ({ useQuery: (_: unknown, args: unknown) => { guest.asked.push(args); return args === "skip" ? undefined : guest.content; }, useMutation: () => vi.fn() }));
const messages = import.meta.glob<{ GuestReceipt: Record<string, string> }>("../../messages/*.json", { eager: true, import: "default" });

let root: Root;
const text = () => document.body.textContent ?? "";
const draw = (content: PaperContent, size: "a4" | "80" | "58" = "a4", mark: "original" | "copy" | null = "original") => act(async () => root.render(createElement(PaperDocument, { paper: content, size, mark })));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

describe("words on papers", () => {
  it("writes days in the resort's day, and in the Buddhist year on a Thai paper", () => {
    // 01:30 on the 24th in Bangkok.
    expect([paperDay(Date.parse("2026-12-23T18:30:00Z"), "both"), paperDay("2026-12-23", "th")]).toEqual(["24 Dec 2026", "23 ธ.ค. 2569"]);
  });
  it("writes amounts and tax IDs as Thai papers do, and never the placeholder", () => {
    expect([paperMoney(123_450), paperMoney(-5), paperTaxId(TAX_ID)]).toEqual(["1,234.50", "−0.05", "0 1055 61000 00 3"]);
    expect([hasTaxId({ taxId: TAX_ID }), hasTaxId({ taxId: "0000000000000" })]).toEqual([true, false]);
    expect(methodWords("barter")).toEqual(["barter", "barter"]);
  });
  it("explains a line whose price isn't what was paid", () => {
    expect(lineNotes(line())).toEqual([]);
    expect(lineNotes(line({ qty: 2, amount: 200_000, covered: 150_000, before: 50_000 }))).toEqual([{ word: "discount", value: "−140.00" }, { word: "paidBefore", value: "−500.00" }]);
    const rest = line({ part: "balance", covered: 57_000, before: 50_000, vatBase: 57_000 });
    expect([lineNotes(rest), unitOf(rest)]).toEqual([[{ word: "fullPrice", value: "1,070.00" }, { word: "paidBefore", value: "−500.00" }], { qty: 1, price: 57_000 }]);
    // A first part: nothing came before it, so the rest is still to pay.
    expect(lineNotes(line({ part: "deposit", covered: 30_000, vatBase: 30_000 }))).toEqual([{ word: "stillToPay", value: "770.00" }]);
  });
});

describe("the drawn paper", () => {
  it("a plain receipt says it is no tax invoice, on A4 and on the roll", async () => {
    for (const size of ["a4", "80", "58"] as const) {
      await draw(paper(), size);
      expect(document.querySelector("[data-testid=paper]")?.getAttribute("data-paper")).toBe(size);
      for (const words of ["ใบเสร็จรับเงิน", "R-000418", "ไม่ใช่ใบกำกับภาษี", "ต้นฉบับ", "70.00", "฿1,070.00"]) expect(text()).toContain(words);
    }
  });
  it("a receipt without VAT is no tax invoice either, and shows money handed over, change and Thai words", async () => {
    for (const size of ["a4", "80"] as const) {
      await draw(paper({ lines: [line({ vatProfile: "exempt", vatBase: 0, nameTh: "บริการ: Thai massage" })], tenders: [{ method: "cash", amount: 107_000, received: 110_000 }], fromRecord: Date.parse("2026-12-24T03:00:00Z") }), size);
      for (const words of ["Not a tax invoice", "บริการ: Thai massage", "1,100.00", "Change", "30.00", "Made from the record on 24 Dec 2026"]) expect(text()).toContain(words);
    }
  });
  it("a package whose VAT counts at each visit says so on every size, and never that it has none or is exempt", async () => {
    const sessions = line({ name: "Thai 5", vatBase: 0, vatLater: true }), robe = line({ name: "Robe", unitPrice: 90_000, amount: 90_000 });
    for (const size of ["a4", "80", "58"] as const) {
      await draw(paper({ lines: [sessions] }), size);
      expect(text(), size).toContain("VAT on the sessions counts with each visit");
      expect(text(), size).not.toMatch(/No VAT|ยกเว้น/);
      await draw(paper({ lines: [sessions, robe] }), size);
      expect(text(), size).toContain("VAT on the sessions counts with each visit");
      expect(text(), size).not.toContain("ยกเว้น");
    }
  });
  it("every kind goes on the roll, with what an invoice or credit note must say", async () => {
    await draw(paper({ kind: "invoice", number: "INV1", tenders: [], left: 57_000, billState: "partPaid", dueDate: "2026-12-30", payNote: "Sample Bank" }), "58");
    for (const words of ["INV1", "To pay฿570.00", "30 Dec 2026", "Sample Bank", "Not a tax invoice"]) expect(text()).toContain(words);
    const paid = paperTotalsOf([line()]), back = paperTotalsOf([line({ amount: 53_500, vatBase: 53_500 })]);
    await draw(paper({ kind: "creditNote", correction: { number: "T1", at: 1, before: paid, after: back }, lines: [line({ unitPrice: 53_500, amount: 53_500, vatBase: 53_500 })] }), "80");
    expect(document.querySelector("[data-testid=paper]")?.getAttribute("data-paper")).toBe("80");
    for (const words of ["Value before1,000.00", "Correct value500.00", "Difference500.00"]) expect(text()).toContain(words);
  });
  it("a closed invoice never reads as paid", async () => {
    for (const size of ["a4", "80"] as const) {
      await draw(paper({ kind: "invoice", tenders: [], left: null, billState: "closed" }), size);
      expect(document.querySelector("[data-testid=paper-over]")?.textContent).toContain("Closed");
      expect(text()).not.toMatch(/Paid in full|To pay/);
    }
  });
  it("a tax invoice has what the law asks for, and names the receipt it replaces", async () => {
    await draw(paper({ kind: "taxInvoice", number: "T2026-00000-000001", receiptNumber: "R-000418", buyer: { name: "Sample Trading", taxId: TAX_ID, branchCode: "00002", address: "2 Sample Road" } }), "a4", "copy");
    for (const words of ["ใบกำกับภาษี", "T2026-00000-000001", "24 Dec 2026", "Auralis Cove Co., Ltd.", "1 Sample Road", "สำนักงานใหญ่", "Sample Trading", "2 Sample Road", "สาขาที่", "00002", "Thai massage", "1,000.00", "VAT 7%70.00", "Replaces R-000418", "หนึ่งพันเจ็ดสิบบาทถ้วน", "สำเนา"]) expect(text()).toContain(words);
    expect(text()).not.toContain("ไม่ใช่ใบกำกับภาษี");
  });
  it("a credit note names its first paper, the three values and why", async () => {
    const paid = paperTotalsOf([line()]), back = paperTotalsOf([line({ amount: 53_500, vatBase: 53_500 })]);
    await draw(paper({ kind: "creditNote", number: "CN2026-00000-000001", lines: [line({ unitPrice: 53_500, amount: 53_500, vatBase: 53_500 })], reason: "Cut short", correction: { number: "T2026-00000-000001", at: Date.parse("2026-12-20T03:00:00Z"), before: paid, after: back } }));
    for (const words of ["Value before1,000.00", "Correct value500.00", "Difference500.00", "VAT 7%35.00", "฿535.00", "T2026-00000-000001, 20 Dec 2026. Cut short"]) expect(text()).toContain(words);
  });
  it("lines without VAT are marked beside lines with VAT", async () => {
    await draw(paper({ language: "en", lines: [line(), line({ name: "Health check", vatProfile: "exempt", vatBase: 0 })] }));
    for (const words of ["Health check *", "* Value without VAT1,070.00", "Before VAT1,000.00", "Total฿2,140.00"]) expect(text()).toContain(words);
    expect(text()).not.toMatch(/[ก-ฮ]/);
  });
  it("a line that is only partly without VAT is marked too", async () => {
    for (const size of ["a4", "80"] as const) {
      await draw(paper({ language: "en", lines: [line({ name: "Oil" }), line({ name: "Week package", vatBase: 50_000 })] }), size);
      expect(text()).toContain("Week package *");
      expect(text()).not.toContain("Oil *");
    }
  });
  it("a paper that no longer counts says so over the whole page and has no original mark; an email is not printed as a name", async () => {
    for (const status of ["cancelled", "replaced"] as const) {
      await draw(paper({ status, by: "narin@example.com" }));
      expect(document.querySelector("[data-testid=paper-over]")).not.toBeNull();
      expect(document.querySelector("[data-testid=paper-mark]")).toBeNull();
      expect(text()).not.toContain("@");
    }
  });
  it("prints the roll at its own length", () => {
    expect(paperPrintCss("80", 378)).toContain("size: 80mm 105mm");
    expect(paperPrintCss("58", 0)).toContain("size: 58mm 60mm");
    expect(paperPrintCss("a4", 378)).toContain("size: A4");
  });
});

describe("what a customer gets", () => {
  it("the message says the number and amount, never what was bought", () => {
    const invoice = paper({ kind: "invoice", number: "INV2026-00000-000004", left: 57_000, dueDate: "2026-12-30" });
    expect(paperMessage(invoice, false, "LINK")).toBe("Hello. Here is your invoice INV2026-00000-000004, ฿570.00 to pay by 30 Dec 2026. LINK");
    expect(paperMessage(invoice, true, "LINK")).toBe("สวัสดี นี่คือใบแจ้งหนี้ INV2026-00000-000004 ยอด ฿570.00 กรุณาชำระภายใน 30 ธ.ค. 2569 LINK");
    expect(paperMessage(paper(), false, "LINK")).toBe("Hello. Here is your receipt R-000418 for ฿1,070.00. LINK");
  });
  it.each(LOCALES)("%s: every kind and state has its words, and the contents wait for a tap", async (locale) => {
    const errors: string[] = [], seen = new Set<string | undefined>();
    const cases: Partial<PaperContent>[] = [{ kind: "receipt", refunded: 1000 }, { kind: "refund" }, { kind: "invoice", left: 57_000, billState: "partPaid", dueDate: "2026-12-30", payNote: "Sample Bank" }, { kind: "invoice", left: null, billState: "closed" }, { kind: "taxInvoice" }, { kind: "creditNote" }, { status: "cancelled" }, { status: "replaced" }];
    for (const [index, patch] of cases.entries()) {
      const { kind, number, at, currency, totals, seller, status, billState, left, dueDate, refunded } = paper(patch);
      const view: GuestPaperView = { state: "paper", kind, number, at, currency, total: totals.total, from: seller.legalName, status, billState, left, dueDate, refunded };
      guest.content = { ...paper(patch), state: "content" };
      guest.asked.length = 0;
      // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
      await act(async () => root.render(createElement(IntlProvider, { locale, timeZone: "Asia/Bangkok", messages: { GuestReceipt: messages[`../../messages/${locale}.json`].GuestReceipt }, onError: (error: Error) => void errors.push(error.message), children: createElement(GuestPaper, { key: index, view, token: "secret" }) })));
      seen.add(document.querySelector("[data-testid=guest-receipt-status]")?.textContent ?? undefined);
      expect(text()).not.toContain("Thai massage");
      // Not even asked for before the tap.
      expect(guest.asked.every((args) => args === "skip")).toBe(true);
      await act(async () => document.querySelector("button")!.click());
      expect(text()).toContain("Thai massage");
    }
    expect(errors).toEqual([]);
    expect(seen.size).toBeGreaterThanOrEqual(6);
  });
});
