// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import th from "../../messages/partners/th.json";
import { hold } from "../support/hold";

// The admin payout run and the partner's Payouts page. Only the Convex client and the
// router are replaced; the tab, the hold button, the toast and the portal copy are real.
const backend = vi.hoisted(() => ({
  results: new Map<string, unknown>(),
  args: new Map<string, unknown>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));
const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    backend.args.set(nameOf(ref), args);
    const result = backend.results.get(nameOf(ref));
    if (result instanceof Error) throw result;
    return result;
  },
  useMutation: (ref: unknown) => {
    const name = nameOf(ref);
    if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
    return backend.mutations.get(name);
  },
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  usePathname: () => "/partners/payouts",
  usePageSearchParams: () => new URLSearchParams(""),
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const { IntlProvider } = await import("use-intl");
const { PayoutsTab } = await import("@/components/admin/marketing/affiliates/PayoutsTab");
const { parseBaht, transferListCsv } = await import("@/components/admin/marketing/affiliates/payouts/StatementsTable");
type PayoutRun = import("@/components/admin/marketing/affiliates/payouts/types").PayoutRun;
type PayoutRow = import("@/components/admin/marketing/affiliates/payouts/types").PayoutRow;
const { PortalPayouts, PortalStatementDocument } = await import("@/components/partners/PortalPayouts");

const RUN = "marketing/statements:run";
const MARK_PAID = "marketing/statements:markPaid";
const UNDO_PAID = "marketing/statements:undoPaid";
const SET_WITHHOLDING = "marketing/statements:setWithholding";
const PORTAL = "marketing/statements:portalStatements";
const PORTAL_STATEMENT = "marketing/statements:portalStatement";
const PORTAL_CERTIFICATE = "marketing/statements:portalPrintData";
const ME = "marketing/partnerProfiles:me";
const T = th.Partners.payouts;

const sid = (name: string) => name as Id<"affiliateStatements">;
const row = (over: Partial<PayoutRow> = {}): PayoutRow => ({
  statementId: sid("s-anna"), revision: 3, affiliateId: "anna" as Id<"marketingAffiliates">,
  name: "Anna Driver", reference: "AFF-20270131-anna", status: "closed",
  commission: 120_000, reversals: 0, carriedIn: 0, gross: 120_000,
  withholding: null, payeeLabel: null, net: 120_000,
  payTo: { kind: "promptpay", bank: "PromptPay", account: "··5521" },
  checks: [{ key: "approved", ok: true, detail: "" }, { key: "resort", ok: true, detail: "" }, { key: "method", ok: true, detail: "" }],
  lineCount: 4, carriedTo: null, transferRef: null, paidAt: null, paidOn: null, certificate: false, certificateNo: null,
  ready: true, carry: false, minPayout: 50_000, carryOver: true,
  ...over,
});
const run = (rows: PayoutRow[], over: Partial<PayoutRun> = {}): PayoutRun => ({
  periodFrom: "2027-01-01", periodTo: "2027-01-31", payBy: "2027-02-05", programVersion: 2, closedOn: "2027-02-01",
  partial: false, ready: true, paid: false, paidAt: null, paidByEmail: null, undoUntil: null, checkedAt: Date.UTC(2027, 1, 1),
  totals: { commission: 0, withheld: 0, transfer: 0, statements: rows.length, carried: 0, carriedAmount: 0, certificates: 0 },
  checks: [
    { key: "approved", title: "Commission approved", applies: true, ok: true, failing: [] },
    { key: "method", title: "Payout details", applies: true, ok: true, failing: [] },
  ],
  rows,
  ...over,
});
const view = (value: PayoutRun | null, over: Record<string, unknown> = {}) => ({
  enabled: true, withholdingEnabled: false,
  open: { periodFrom: "2027-02-01", periodTo: "2027-02-28", closesOn: "2027-03-01", payBy: "2027-03-05" },
  periods: value ? [value.periodTo] : [], unpaidEarlier: [], run: value, ...over,
});

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend.results.clear();
  backend.args.clear();
  backend.mutations.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (node: ReactElement) => act(async () => root.render(node));
const portal = (node: ReactElement) =>
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  render(createElement(IntlProvider, { locale: "th", messages: th, timeZone: "Asia/Bangkok", children: node }));
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text);
const holdButton = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => /Hold to mark|Nothing ready to pay/.test(item.textContent ?? ""))!;
const mutation = (name: string) => {
  if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
  return backend.mutations.get(name)!;
};
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("admin payout run", () => {
  it("keeps the hold button shut while a check is open, and names the failing partner", async () => {
    const blocked = row({ name: "Somchai", ready: false, checks: [{ key: "approved", ok: true, detail: "" }, { key: "tax", ok: false, detail: "ID number missing for the 50 ทวิ" }] });
    backend.results.set(RUN, view(run([blocked], {
      ready: false,
      checks: [{ key: "tax", title: "ID number for the 50 ทวิ", applies: true, ok: false, failing: [{ statementId: blocked.statementId, name: "Somchai", detail: "ID number missing for the 50 ทวิ" }] }],
    })));
    await render(createElement(PayoutsTab));
    expect(document.body.textContent).toContain("1 check open");
    expect(document.body.textContent).toContain("Somchai: ID number missing for the 50 ทวิ");
    expect(document.body.textContent).toContain("Opens once the checks pass.");
    expect(holdButton().disabled).toBe(true);
    expect(holdButton().textContent).toContain("Nothing ready to pay");
    expect(document.querySelector('[data-testid="payout-row"]')?.textContent).toContain("Needs ID");

    // Check again re-reads the run; once it passes, the hold opens.
    await act(async () => button("Check again")!.click());
    expect(mutation("marketing/statements:recheck")).toHaveBeenCalledWith({ period: "2027-01-31" });
    backend.results.set(RUN, view(run([row({ name: "Somchai" })])));
    await render(createElement(PayoutsTab));
    expect(holdButton().disabled).toBe(false);
    expect(document.body.textContent).toContain("Ready to pay");
    expect(document.body.textContent).toContain("Hold to mark ฿1,200.00 paid");
  });

  it("links each partner's row to its own statement, and says the 40(2) rule once, in a tip", async () => {
    backend.results.set(RUN, view(run([row({ name: "Somchai" }), row({ statementId: sid("s-ben"), name: "Ben Hotel" })])));
    await render(createElement(PayoutsTab));
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="payout-row"] a[aria-label$=" statement"]')];
    expect(links.map((link) => [link.textContent, link.getAttribute("href"), link.target])).toEqual([
      ["Somchai", "/admin/marketing/affiliates/statement/s-anna", "_blank"],
      ["Ben Hotel", "/admin/marketing/affiliates/statement/s-ben", "_blank"],
    ]);
    // Not repeated under the run: the table's tip and Settings carry it.
    expect(document.body.textContent).not.toContain("This doesn't move money");
  });

  it("marks the run paid with a full hold, sends the bank refs it was given, and offers Undo in the toast", async () => {
    vi.useFakeTimers();
    const anna = row();
    const ben = row({ statementId: sid("s-ben"), name: "Ben Hotel", revision: 7, net: 30_000, gross: 30_000 });
    backend.results.set(RUN, view(run([anna, ben])));
    mutation(MARK_PAID).mockResolvedValue({ statements: 2, carried: 0, total: 150_000 });
    await render(createElement(PayoutsTab));
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Bank reference for Ben Hotel"]')!, " KB-0088 ");

    await hold(holdButton(), 1000);
    expect(mutation(MARK_PAID)).toHaveBeenCalledTimes(1);
    expect(mutation(MARK_PAID)).toHaveBeenCalledWith({
      period: "2027-01-31",
      expected: [{ statementId: "s-anna", revision: 3 }, { statementId: "s-ben", revision: 7 }],
      expectedTotal: 150_000,
      paidOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      transferRefs: { "s-ben": " KB-0088 " },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const toast = document.querySelector<HTMLElement>('[data-testid="toast"]')!;
    expect(toast.textContent).toContain("฿1,500.00 marked paid · 2 statements");
    await act(async () => [...toast.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Undo")!.click());
    expect(mutation(UNDO_PAID)).toHaveBeenCalledWith({ period: "2027-01-31" });
  });

  it("offers a plain confirm instead of the hold", async () => {
    backend.results.set(RUN, view(run([row()])));
    mutation(MARK_PAID).mockResolvedValue({ statements: 1, carried: 0, total: 120_000 });
    await render(createElement(PayoutsTab));
    await act(async () => button("Use a confirm button instead")!.click());
    const confirm = document.querySelector('[data-testid="mark-paid-confirm"]')!;
    expect(confirm.textContent).toContain("Mark ฿1,200.00 as paid?");
    // Finance enters the day the money actually went out.
    await type(document.querySelector<HTMLInputElement>('input[type="date"]')!, "2027-02-03");
    await act(async () => button("Mark paid")!.click());
    expect(mutation(MARK_PAID)).toHaveBeenCalledWith({ period: "2027-01-31", expected: [{ statementId: "s-anna", revision: 3 }], expectedTotal: 120_000, paidOn: "2027-02-03" });
    expect(document.querySelector('[data-testid="mark-paid-confirm"]')).toBeNull();
  });

  it("shows a paid run with who marked it, Undo while the window is open, and no hold", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 1, 5, 3, 1) });
    backend.results.set(RUN, view(run([row({ status: "paid", transferRef: "KB-1", paidAt: Date.UTC(2027, 1, 5, 3) })], {
      paid: true, ready: false, paidAt: Date.UTC(2027, 1, 5, 3), paidByEmail: "finance@resort.example", undoUntil: Date.UTC(2027, 1, 5, 3, 10),
    })));
    await render(createElement(PayoutsTab));
    expect(document.body.textContent).toContain("Marked paid by finance@resort.example");
    expect(document.body.textContent).toContain("Ref KB-1");
    expect(holdButton()).toBeUndefined();
    await act(async () => button("Undo")!.click());
    expect(mutation(UNDO_PAID)).toHaveBeenCalledWith({ period: "2027-01-31" });
  });

  it("hides Undo once its window has passed, without waiting for the query", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.UTC(2027, 1, 5, 3));
    backend.results.set(RUN, view(run([row({ status: "paid", paidAt: Date.now() })], {
      paid: true, ready: false, paidAt: Date.now(), paidByEmail: "finance@resort.example", undoUntil: Date.now() + 60_000,
    })));
    await render(createElement(PayoutsTab));
    expect(button("Undo")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(button("Undo")).toBeUndefined();
  });

  it("pays the rows whose checks pass and says why a blocked row waits", async () => {
    vi.useFakeTimers();
    const lotus = row({
      statementId: sid("s-lotus"), name: "Lotus Travel", ready: false, net: 85_000,
      checks: [{ key: "approved", ok: true, detail: "" }, { key: "tax", ok: false, detail: "ID number missing for the 50 ทวิ" }],
    });
    backend.results.set(RUN, view(run([row(), lotus], {
      ready: false,
      checks: [{ key: "tax", title: "ID number for the 50 ทวิ", applies: true, ok: false, failing: [{ statementId: lotus.statementId, name: "Lotus Travel", detail: "ID number missing for the 50 ทวิ" }] }],
    })));
    mutation(MARK_PAID).mockResolvedValue({ statements: 1, carried: 0, total: 120_000 });
    await render(createElement(PayoutsTab));
    expect(holdButton().disabled).toBe(false);
    expect(holdButton().textContent).toContain("Hold to mark ฿1,200.00 paid");
    expect(document.body.textContent).toContain("Pays 1 of 2 · 1 waiting on checks");
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="payout-row"]')];
    expect(rows[1]!.textContent).toContain("Needs ID");
    expect(rows[1]!.textContent).toContain("ID number missing for the 50 ทวิ · not in this payment");
    expect(document.querySelector('input[aria-label="Bank reference for Lotus Travel"]')).toBeNull();
    await hold(holdButton(), 1000);
    expect(mutation(MARK_PAID)).toHaveBeenCalledWith(expect.objectContaining({ expected: [{ statementId: "s-anna", revision: 3 }], expectedTotal: 120_000 }));
  });

  it("flags a sale that changed after close and carries a row that fell under the minimum", async () => {
    const changed = row({ name: "Kata Tours", gross: 0, net: 0, carry: true, ready: false, checks: [{ key: "late", ok: false, detail: "A sale changed after close — check again" }] });
    backend.results.set(RUN, view(run([changed], {
      ready: false,
      checks: [{ key: "late", title: "Sales unchanged since close", applies: true, ok: false, failing: [{ statementId: changed.statementId, name: "Kata Tours", detail: "A sale changed after close — check again" }] }],
    })));
    await render(createElement(PayoutsTab));
    expect(document.body.textContent).toContain("Kata Tours: A sale changed after close — check again");
    expect(document.querySelector('[data-testid="payout-row"]')!.textContent).toContain("Sale changed");
    // Checked again: it carries over instead of being paid.
    backend.results.set(RUN, view(run([row({ ...changed, ready: true, checks: [{ key: "late", ok: true, detail: "" }] })])));
    await render(createElement(PayoutsTab));
    const carried = document.querySelector('[data-testid="payout-row"]')!;
    expect(carried.textContent).toContain("Under ฿500 · carries over");
    expect(carried.textContent).not.toContain("฿0.00");
  });

  it("names carried rows by the carry-over setting frozen at close", async () => {
    backend.results.set(RUN, view(run([
      row({ name: "Anna Driver", status: "carried", gross: 30_000, carriedTo: "2027-02-28" }),
      row({ statementId: sid("s-ben"), name: "Ben Hotel", status: "carried", gross: 30_000, carriedTo: "2027-02-28", carryOver: false, minPayout: 40_000 }),
      row({ statementId: sid("s-cat"), name: "Cat Cafe", status: "carried", gross: -5_000, carriedTo: "2027-02-28" }),
    ])));
    await render(createElement(PayoutsTab));
    const badges = [...document.querySelectorAll<HTMLElement>('[data-testid="payout-row"]')].map((item) => item.lastElementChild!.textContent);
    expect(badges).toEqual(["Carried to Feb", "Waits for ฿400", "Minus carried to Feb"]);
  });

  it("points to an earlier run that still has statements to pay", async () => {
    backend.results.set(RUN, view(run([row()]), { unpaidEarlier: ["2026-12-31"], periods: ["2027-01-31", "2026-12-31"] }));
    await render(createElement(PayoutsTab));
    const earlier = [...document.querySelectorAll("button")].find((item) => item.textContent?.includes("1 earlier run unpaid"))!;
    expect(earlier).toBeTruthy();
    await act(async () => earlier.click());
    expect(backend.args.get(RUN)).toEqual({ period: "2026-12-31" });
  });

  it("takes a Thai individual's 40(2) amount inline and saves it in satang", async () => {
    const somchai = row({
      name: "Somchai",
      withholding: { payee: "individual", bps: null, amount: 0, form: "ภ.ง.ด.3", confirmed: false },
      payeeLabel: "Individual · 40(2)",
      checks: [{ key: "withholding", ok: false, detail: "Enter the 40(2) amount your accountant confirms" }],
    });
    backend.results.set(RUN, view(run([somchai], { ready: false }), { withholdingEnabled: true }));
    await render(createElement(PayoutsTab));
    const input = document.querySelector<HTMLInputElement>('input[aria-label="40(2) withholding for Somchai"]')!;
    expect(input).toBeTruthy();
    expect(document.body.textContent).toContain("Not confirmed");
    expect(button("Confirm")!.disabled).toBe(true);
    await type(input, "51.40");
    await act(async () => button("Confirm")!.click());
    expect(mutation(SET_WITHHOLDING)).toHaveBeenCalledWith({ statementId: "s-anna", amount: 5140, expectedRevision: 3 });
  });

  it("refuses the tab to roles without payouts", async () => {
    const { MarketingAccessProvider } = await import("@/components/admin/marketing/MarketingAccess");
    const capabilities = { view: true, sales: true, draft: true, publish: true, spend: false, partners: true, reviewCredits: false, manageAccess: false, programme: false, payouts: false };
    // eslint-disable-next-line react/no-children-prop -- the provider's props type requires children.
    await render(createElement(MarketingAccessProvider, { value: { email: null, role: "marketer", pendingInvitation: null, capabilities }, children: createElement(PayoutsTab) }));
    expect(document.body.textContent).toContain("Payouts are for the owner and finance");
  });
});

describe("transfer list and amounts", () => {
  it("lists only what to transfer, with the masked account and the bank ref or statement reference", () => {
    const csv = transferListCsv([
      row(),
      row({ statementId: sid("s-ben"), name: "Ben, Hotel", net: 30_050, transferRef: "KB-9", payTo: { kind: "bank", bank: "KBank", account: "··1234" } }),
      row({ statementId: sid("s-carried"), name: "Carried", status: "carried", net: 0 }),
      row({ statementId: sid("s-zero"), name: "Zero", net: 0 }),
    ]);
    expect(csv.trim().split(/\r?\n/)).toEqual([
      "Partner,Method,Account,Amount (THB),Reference",
      "Anna Driver,PromptPay,··5521,1200.00,AFF-20270131-anna",
      '"Ben, Hotel",KBank,··1234,300.50,KB-9',
    ]);
  });

  it("reads baht with up to two decimals as satang", () => {
    expect(parseBaht("51.4")).toBe(5140);
    expect(parseBaht("฿1,200.05")).toBe(120_005);
    expect(parseBaht("0")).toBe(0);
    expect(parseBaht("1.234")).toBeNull();
    expect(parseBaht("-5")).toBeNull();
  });
});

const statement = (over: Record<string, unknown> = {}) => ({
  statementId: sid("s-jan"), periodFrom: "2027-01-01", periodTo: "2027-01-31", payBy: "2027-02-05", status: "closed",
  reference: "AFF-20270131-somchai", commission: 120_000, reversals: 0, carriedIn: 0, gross: 120_000,
  withholding: { payee: "individual", bps: null, amount: 0, form: "ภ.ง.ด.3", confirmed: true }, net: 120_000,
  payTo: { kind: "promptpay", bank: "PromptPay", account: "··5521" },
  paidAt: null, paidOn: null, transferRef: null, carriedTo: null, lineCount: 11, certificate: false, certificateNo: null,
  minPayout: 50_000, carryOver: true, ...over,
});
const portalView = (statements: unknown[]) => ({
  enabled: true, withholdingEnabled: true,
  open: { periodFrom: "2027-02-01", periodTo: "2027-02-28", closesOn: "2027-03-01", payBy: "2027-03-05", soFar: 45_000, minPayout: 50_000 },
  statements,
});

describe("partner Payouts page", () => {
  it("shows the open period and the latest statement's steps in Thai while it waits to be sent", async () => {
    backend.results.set(PORTAL, portalView([statement()]));
    backend.results.set(ME, { name: "สมชาย ใ." });
    await portal(createElement(PortalPayouts));
    const text = document.body.textContent ?? "";
    expect(document.querySelector("h1")?.textContent).toBe(T.title);
    expect(text).toContain(T.soFar);
    expect(text).toContain("฿450.00");
    expect(text).toContain("ขั้นต่ำ ฿500.00");
    const steps = [...document.querySelectorAll<HTMLElement>('[data-slot="transfer-steps"] li')];
    expect(steps.map((step) => step.querySelector("p")!.textContent!.split(",")[0])).toEqual([T.steps.approved, "หัก ณ ที่จ่าย ฿0.00", T.steps.sent, T.steps.arrived]);
    expect(steps.map((step) => step.dataset.state)).toEqual(["done", "active", "pending", "pending"]);
    expect(steps[1]!.textContent).toContain("บุคคลธรรมดา · ภ.ง.ด.3");
    expect(document.querySelector('[data-slot="transfer-steps"]')!.getAttribute("data-status")).toBe("processing");
    expect(text).toContain(T.status.processing);
    expect(text).toContain("สมชาย ใ.");
    // The statement is a tap away; no 50 ทวิ until it is paid with tax withheld.
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a")].map((link) => [link.textContent, link.getAttribute("href")]);
    expect(links).toContainEqual([T.statement, "/partners/statement/s-jan"]);
    expect(links.some(([label]) => label === T.certificate)).toBe(false);
  });

  it("completes every step once the resort marks it paid, with the transfer ref and the 50 ทวิ", async () => {
    backend.results.set(PORTAL, portalView([
      statement({ status: "paid", paidAt: Date.UTC(2027, 1, 5, 3), transferRef: "KB-2701-0088", certificate: true, withholding: { payee: "individual", bps: null, amount: 3_600, form: "ภ.ง.ด.3", confirmed: true }, net: 116_400 }),
      statement({ statementId: sid("s-dec"), periodFrom: "2026-12-01", periodTo: "2026-12-31", status: "paid", paidAt: Date.UTC(2027, 0, 5, 3), transferRef: "KB-1", net: 80_000 }),
    ]));
    backend.results.set(ME, { name: "สมชาย ใ." });
    await portal(createElement(PortalPayouts));
    const transfer = document.querySelector('[data-slot="transfer-steps"]')!;
    expect(transfer.getAttribute("data-status")).toBe("completed");
    expect([...transfer.querySelectorAll<HTMLElement>("li")].map((step) => step.dataset.state)).toEqual(["done", "done", "done", "done"]);
    expect(transfer.textContent).toContain("฿1,164.00");
    expect(transfer.textContent).toContain("หัก ณ ที่จ่าย ฿36.00");
    expect(transfer.textContent).toContain("KB-2701-0088");
    expect(transfer.textContent).toContain(T.status.completed);
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a")].map((link) => [link.textContent, link.getAttribute("href")]);
    expect(links).toContainEqual([T.certificate, "/partners/statement/s-jan?doc=50"]);
    // Earlier statements are rows with the paid date, the ref and the amount.
    const past = document.querySelector<HTMLElement>('[data-testid="payout-row"]')!;
    expect(past.textContent).toContain("โอนแล้ว");
    expect(past.textContent).toContain("อ้างอิง KB-1");
    expect(past.textContent).toContain("฿800.00");
    expect(past.querySelector("a")?.getAttribute("href")).toBe("/partners/statement/s-dec");
  });

  it("explains a carried statement instead of a transfer", async () => {
    backend.results.set(PORTAL, portalView([statement({ status: "carried", gross: 30_000, net: 30_000, withholding: null, carriedTo: "2027-02-28" })]));
    await portal(createElement(PortalPayouts));
    expect(document.querySelector('[data-slot="transfer-steps"]')).toBeNull();
    expect(document.body.textContent).toContain("ยอด ฿300.00 ยังไม่ถึงขั้นต่ำ ฿500.00");
  });

  it("uses the minimum frozen at close, and says a balance waits when carry-over is off", async () => {
    backend.results.set(PORTAL, portalView([statement({ status: "carried", gross: 20_000, withholding: null, carriedTo: "2027-02-28", minPayout: 30_000 })]));
    await portal(createElement(PortalPayouts));
    expect(document.body.textContent).toContain("ยอด ฿200.00 ยังไม่ถึงขั้นต่ำ ฿300.00");
    backend.results.set(PORTAL, portalView([statement({ status: "carried", gross: 20_000, withholding: null, carriedTo: "2027-02-28", carryOver: false })]));
    await portal(createElement(PortalPayouts));
    expect(document.body.textContent).toContain("ยอด ฿200.00 ยังไม่ถึงขั้นต่ำ ฿500.00 · รอจนยอดรวมถึงขั้นต่ำ");
  });

  it("says when there is nothing yet", async () => {
    backend.results.set(PORTAL, portalView([]));
    await portal(createElement(PortalPayouts));
    expect(document.body.textContent).toContain(T.noStatements);
  });

  it("prints the partner's statement in Thai and shows a refusal as not found", async () => {
    backend.results.set(PORTAL_STATEMENT, {
      partner: { name: "Somchai" }, statement: statement(),
      lines: [{ at: Date.UTC(2027, 0, 9), kind: "earn", note: null, categories: ["spa"], amount: 120_000 }],
      payer: { name: "360 Tour Resort", address: "", taxId: "0105555123450", branch: "00000" }, payee: null,
    });
    await portal(createElement(PortalStatementDocument, { statementId: sid("s-jan"), certificate: false }));
    expect(document.querySelector('[data-testid="statement-print"]')?.textContent).toContain(T.doc.title);
    expect(document.body.textContent).toContain(`${T.doc.kinds.earn} · ${T.doc.categories.spa}`);
    expect(button(T.print)).toBeTruthy();

    // A carried statement's lines moved to the next one: it says where, not "no lines".
    backend.results.set(PORTAL_STATEMENT, {
      partner: { name: "Somchai" }, statement: statement({ status: "carried", carriedTo: "2027-02-28" }), lines: [],
      payer: { name: "360 Tour Resort", address: "", taxId: "0105555123450", branch: "00000" }, payee: null,
    });
    await portal(createElement(PortalStatementDocument, { statementId: sid("s-jan"), certificate: false }));
    expect(document.querySelector("tbody")?.textContent).toContain(T.doc.carriedTo);
    expect(document.querySelector("tbody")?.textContent).not.toContain(T.doc.noLines);

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    backend.results.set(PORTAL_STATEMENT, new Error("NOT_FOUND"));
    await render(createElement("div"));
    await portal(createElement(PortalStatementDocument, { statementId: sid("s-other"), certificate: false }));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(T.notFound);
  });
});

describe("50 ทวิ print", () => {
  it("prints the certificate's running number and the transfer date", async () => {
    backend.results.set(PORTAL_CERTIFICATE, {
      statement: statement({ status: "paid", paidAt: Date.UTC(2027, 1, 5, 3), paidOn: "2027-02-03", certificate: true, certificateNo: "2027/0003", withholding: { payee: "company", bps: 300, amount: 3_600, form: "ภ.ง.ด.53", confirmed: true } }),
      payer: { name: "Samui Resort Co., Ltd.", address: "9 Hill Road", taxId: "0105555123450", branch: "00000" },
      payee: { payee: "company", legalName: "Kata Co., Ltd.", taxId: "0105536000011", taxBranch: "", address: "1 Beach Road" },
    });
    await portal(createElement(PortalStatementDocument, { statementId: sid("s-jan"), certificate: true }));
    const certificate = document.querySelector<HTMLElement>('[data-testid="certificate-print"]')!;
    expect(certificate.textContent).toContain("เลขที่ · No. 2027/0003");
    expect(certificate.textContent).toContain("3 ก.พ.");
    expect(certificate.textContent).not.toContain("5 ก.พ.");
  });
});
