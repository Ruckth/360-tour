// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpendDialogProps } from "@/components/admin/marketing/SpendDialog";
import { DashboardView, DEFAULT_REQUEST, type DashboardViewProps, type ReportState } from "@/components/admin/marketing/dashboard/DashboardView";
import { MarketingAccessProvider, type MarketingRole } from "@/components/admin/marketing/MarketingAccess";
import { marketingCapabilities } from 'convex/shared/marketingAccess';
import { csvMeta, salesCsv, summaryCsv } from "@/components/admin/marketing/dashboard/report-csv";
import { formatDateTime, formatMoney } from "@/shared/format";
import { buildBreakdown, businessTotals, prepareReport } from "@/components/admin/marketing/dashboard/report-model";
import type { ReportData, ReportSale } from "convex/shared/marketingReport";
import { dashboardReport, FIXTURE_TODAY, firstRunReport, emptyRangeReport, PROPERTIES, previousPeriodReport, untrackedReport } from "../browser/marketing-dashboard-data";

// The spend dialog is another package's stub: record what the dashboard opens it with.
const spendDialog = vi.hoisted(() => ({ last: null as SpendDialogProps | null }));
vi.mock("@/components/admin/marketing/SpendDialog", () => ({
  SpendDialog: (props: SpendDialogProps) => {
    spendDialog.last = props;
    return null;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const csvLines = (csv: string) => csv.replace(/^﻿/, "").split("\r\n");

describe("CSV export", () => {
  const p = prepareReport(dashboardReport(), { property: "all", touch: "last" });

  it("starts with # lines that explain how the figures were counted", () => {
    expect(csvMeta(p, "All properties").map((cells) => cells[0])).toEqual([
      "# Marketing report",
      "# Time zone: Asia/Bangkok",
      "# Currency: THB",
      "# Attribution: last_touch_30d@1 (last touch)",
      "# Basis: Marketing (visit cohort: sales made in range, all their money to date)",
      "# Conversion: distinct consented sessions behind paid web stays / sessions started in range; breakdowns follow the session link and campaign",
      "# Dates: 2026-10-08 to 2026-11-06",
      "# Property: All properties",
      "# As of: 7 Nov 2026, 06:00 Asia/Bangkok",
    ]);
    const cash = prepareReport(dashboardReport({ basis: "cash", truncated: true, nonThb: 2 }), { property: "prop-canopy", touch: "first" });
    const meta = csvMeta(cash, "Canopy Halo Loft").map((cells) => cells[0]);
    expect(meta).toContain("# Attribution: last_touch_30d@1 (first touch)");
    expect(meta).toContain("# Basis: Finance (cash date: money and coupon settlements dated in range)");
    expect(meta).toContain("# Property: Canopy Halo Loft");
    expect(meta.some((line) => line.startsWith("# Incomplete"))).toBe(true);
    expect(meta).toContain("# Left out: 2 sales in another currency");
  });

  it("exports the current table with positive refunds and its totals", () => {
    const lines = csvLines(summaryCsv(p, "All properties", buildBreakdown(p, "link", [], { key: "net", dir: "desc" }), ""));
    const header = lines.find((line) => line.startsWith("Row,"))!;
    expect(header).toBe("Row,Link,Detail,Sessions,Paid,Other paid sales,Current-link paid stays,Converted sessions,Session conversion %,Discounts,Collected,Refunds,Net");
    const a1 = lines.find((line) => line.startsWith("tracked,/a1,"))!.split(",");
    expect(a1.slice(3)).toEqual(["2310", "24", "0", "0", "24", "1.04", a1[9], "197800", "9600", "188200"]);
    expect(lines.some((line) => /,'-|,-\d/.test(line))).toBe(false);
    expect(lines.find((line) => line.startsWith("not tracked,Not tracked"))).toContain(",352800");
    expect(lines.at(-2)).toMatch(/^total,Tracked total,,11980,132,4,2,130,1\.09,/);
    expect(lines.at(-1)).toBe('total,Business total,"All paid sales, tracked or not",,179,7,2,0,,93700,1554300,38400,1515900');
  });

  it("adds ROAS and spend columns for campaigns and warns that coupons overlap", () => {
    const campaigns = csvLines(summaryCsv(p, "All properties", buildBreakdown(p, "campaign", [], { key: "net", dir: "desc" }), ""));
    expect(campaigns.find((line) => line.startsWith("tracked,Facebook · November escape,"))).toMatch(/,8\.10,45000$/);
    expect(campaigns.find((line) => line.startsWith("tracked,Instagram · Always on,"))).toMatch(/,,$/);
    const coupons = csvLines(summaryCsv(p, "All properties", buildBreakdown(p, "coupon", [], { key: "net", dir: "desc" }), ""));
    expect(coupons).toContain("# Coupons regroup the same sales: never add this table to the source table");
  });

  it("exports one row per sale with the chosen touch", () => {
    const lines = csvLines(salesCsv(p, "All properties"));
    const headerAt = lines.findIndex((line) => line.startsWith("Kind,"));
    expect(lines.length - headerAt - 1).toBe(p.lines.length);
    const refunded = lines.slice(headerAt + 1).filter((line) => line.includes("/a1") && /,4800,/.test(line));
    expect(refunded).toHaveLength(2);
    expect(lines.slice(headerAt + 1).some((line) => line.split(",").includes("'-4800"))).toBe(false);
  });
});

describe("dashboard view", () => {
  let host: HTMLDivElement;
  let root: Root;
  const calls = { request: [] as unknown[], retry: 0, stays: [] as string[], spend: [] as unknown[] };

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    spendDialog.last = null;
    calls.request = [];
    calls.retry = 0;
    calls.stays = [];
    calls.spend = [];
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
  });

  function render(state: ReportState, extra: Partial<DashboardViewProps> = {}, role?: MarketingRole) {
    const props: DashboardViewProps = {
      request: DEFAULT_REQUEST(FIXTURE_TODAY),
      onRequestChange: (r) => calls.request.push(r),
      state,
      onRetry: () => (calls.retry += 1),
      today: FIXTURE_TODAY,
      campaignsHref: "/admin/marketing/campaigns",
      linksHref: "/admin/marketing/links",
      orderHref: (id) => `/admin/receipt/${id}`,
      onOpenStay: (id) => calls.stays.push(id),
      onSaveSpend: async (draft) => void calls.spend.push(draft),
      ...extra,
    };
    const view = createElement(DashboardView, props);
    act(() => root.render(role ? createElement(MarketingAccessProvider, { value: { email: "person@example.com", role, capabilities: marketingCapabilities(role), pendingInvitation: null } }, view) : view));
  }
  const ready = (report = dashboardReport()): ReportState => ({ status: "ready", report });
  const text = () => document.body.textContent ?? "";
  const buttons = (name: string | RegExp) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].filter((b) => (typeof name === "string" ? b.textContent?.trim() === name || b.getAttribute("aria-label") === name : name.test(b.getAttribute("aria-label") ?? b.textContent ?? "")));
  const click = (el: Element) => act(() => (el as HTMLElement).click());

  // December: ฿32,140 came in, ฿30,000 of it for 5-8 January; ฿1,070 was given back on 3 January.
  const december = (basis: "cash" | "cohort"): ReportData => {
    const stay = (id: string, label: string, collected: number, more: Partial<ReportSale>): ReportSale => ({
      kind: "stay", id, label, ref: id.toUpperCase(), channel: "web", bucket: "unknown", createdDay: "2026-12-10", paidDay: "2026-12-10", paid: true, collected, refunded: 0, discount: 0, ...more,
    });
    return {
      ...firstRunReport(), from: "2026-12-01", to: "2026-12-31", basis,
      sales: [stay("jan", "Dana", 3_000_000, basis === "cash" ? { held: [{ day: "2027-01-05", what: "check_in", amount: 3_000_000 }] } : {}), stay("dec", "Nok", 214_000, basis === "cash" ? {} : { refunded: 107_000, refundedLater: 107_000 })],
      ...(basis === "cash" ? { heldRead: true } : {}),
      events: basis === "cash" ? [{ saleId: "jan", kind: "payment", day: "2026-12-10", amount: 3_000_000 }, { saleId: "dec", kind: "payment", day: "2026-12-10", amount: 214_000 }] : [],
    };
  };
  const january = { request: { ...DEFAULT_REQUEST("2027-01-10"), range: { preset: "lastmonth" as const, from: "2026-12-01", to: "2026-12-31" } }, today: "2027-01-10" };

  it("Finance tells the money held for later months apart, adding up to the total", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-10T03:00:00Z") });
    render(ready(december("cash")), { ...january, request: { ...january.request, basis: "cash" } });
    const split = document.querySelector('[data-slot="held-split"]')!;
    expect(split.textContent).toContain("Earned by 31 Dec 2026฿2,140");
    expect(split.textContent).toContain("Held for later months฿30,000");
    expect(text()).toContain("฿32,140");
    const rows = [...split.querySelectorAll('ul[aria-label="Held for later months"] li')].map((li) => li.textContent);
    expect(rows).toEqual(["Dana · JANCheck-in 5 Jan฿30,000"]);
    expect(split.textContent).toContain("an appointment in the month it takes place");
    expect(document.querySelector('[data-slot="refunded-after"]')).toBeNull();
    vi.useRealTimers();
  });

  it("Finance draws the net by how it was paid; Marketing and one property don't", () => {
    const bars = () => document.querySelector('[data-testid="money-by-method"]');
    const cash = december("cash");
    cash.tenderByDay = [
      { day: "2026-12-10", method: "transfer", moneyIn: 3_000_000, moneyOut: 0 }, { day: "2026-12-10", method: "cash", moneyIn: 200_000, moneyOut: 0 },
      { day: "2026-12-11", method: "cash", moneyIn: 20_000, moneyOut: 6_000 }, { day: "2026-12-10", method: "order", moneyIn: 0, moneyOut: 0 },
    ];
    const finance = { ...january, request: { ...january.request, basis: "cash" as const } };
    render(ready(cash), finance);
    expect([...bars()!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Cash฿2,140฿2,200 in · ฿60 given back", "Transfer฿30,000"]);
    render(ready(cash), { ...finance, request: { ...finance.request, property: "prop-canopy" } });
    expect(bars()?.textContent ?? "").not.toContain("฿30,000");
    render(ready(december("cohort")), january);
    expect(bars()).toBeNull();
  });

  it("Finance says so, without a split, when not every sale could be looked at", () => {
    const finance = { ...january, request: { ...january.request, basis: "cash" as const } };
    render(ready({ ...december("cash"), heldRead: undefined }), finance);
    expect(document.querySelector('[data-slot="held-split"]')).toBeNull();
    expect(text()).toContain("Couldn’t work out how much is held for later months. Try fewer days.");
    render(ready(december("cash")), finance);
    expect(text()).not.toContain("Couldn’t work out");
  });

  it("Marketing says what was refunded after the period, and Last month (accounts) opens Finance", () => {
    render(ready(december("cohort")), january);
    expect(document.querySelector('[data-slot="refunded-after"]')!.textContent).toBe("By sale date: ฿1,070 refunded after December is taken off.");
    expect(text()).toContain("฿31,070");
    expect(document.querySelector('[data-slot="held-split"]')).toBeNull();
    click(buttons(/^Dates:/)[0]!);
    click(buttons(/Last month \(accounts\)/)[0]!);
    expect(calls.request.at(-1)).toMatchObject({ basis: "cash", range: { preset: "lastmonth", from: "2026-12-01", to: "2026-12-31" } });
  });

  it.each(["viewer", "finance"] as const)("does not offer setup actions to %s", role => {
    render(ready(firstRunReport()), {}, role);
    expect([...document.querySelectorAll("a")].some(a => /Create a campaign|Make a link/.test(a.textContent ?? ""))).toBe(false);
    expect(text()).toContain("Ask a manager");
  });

  it.each(["viewer", "marketer"] as const)("renders a redacted custom-price stay gracefully for %s", role => {
    const report = dashboardReport();
    const custom = report.sales.find(sale => sale.kind === "stay" && sale.last?.slug === "a1")!;
    custom.customPrice = true;
    custom.discount = 0;
    custom.label = "Guest";
    delete custom.ref;
    report.sales = [custom];
    render(ready(report), {}, role);
    click(buttons("Link")[0]);
    click(buttons(/^\/a1.*Show sales/)[0]);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Guest");
    expect(dialog.textContent).toContain("Custom price");
    expect(dialog.textContent).not.toContain("undefined");
    expect(dialog.textContent).not.toContain("Open booking");
  });

  it("renders the tiles, context line and breakdown from the fixture", () => {
    render(ready());
    expect(text()).toMatch(/Updated 7 Nov( 2026)?, 06:00/);
    expect(text()).not.toContain("Asia/Bangkok · THB");
    expect(text()).not.toContain("Last touch · 30 days");
    expect(text()).not.toContain("last_touch_30d@1");
    expect(text()).toContain("11,980");
    expect(buttons("About paid bookings")).toHaveLength(1);
    expect(buttons("About return on ad spend")).toHaveLength(1);
    expect(text()).toContain("1.09%");
    expect(text()).toContain("฿1,091,700");
    expect(text()).toContain("฿1,515,900");
    expect(text()).toContain("8.01×");
    expect(text()).toContain("Not tracked");
    expect(text()).toContain("Tracked total");
    expect(text()).toContain("Business total");
    expect(text()).toContain("Net collected by source");
    // Explanations moved behind the metric’s information button, without losing the counts.
    click(buttons("About paid bookings")[0]);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("132 of 179 paid stays came from tracked links. 7 checkout orders: money only.");
    click(buttons("About return on ad spend")[0]);
    expect([...document.querySelectorAll('[role="tooltip"]')].map(tip => tip.textContent).join(" ")).toMatch(/2 campaigns with spend · \d+ more campaigns? with sales have no spend/);
  });

  it("opens the spend dialog for the campaigns of a row without spend", async () => {
    render(ready());
    expect(spendDialog.last?.open).toBe(false);
    click(buttons(/^Instagram.*Show campaigns$/)[0]); // drill into instagram
    // The ROAS tile has its own Add spend link; this is the row's.
    const add = buttons("Add spend").find((b) => b.closest("#breakdown"))!;
    click(add);
    expect(spendDialog.last).toMatchObject({
      open: true,
      campaigns: [{ id: "c-ig", name: "Instagram · Always on" }],
      defaults: { campaignId: "c-ig", from: "2026-10-08", to: "2026-11-06" },
    });
    await act(async () => {
      await spendDialog.last!.onSave({ campaignId: "c-ig" as import("convex/_generated/dataModel").Id<"marketingCampaigns">, amount: 500000, from: "2026-10-08", to: "2026-11-06" });
    });
    expect(calls.spend).toEqual([{ campaignId: "c-ig", amount: 500000, from: "2026-10-08", to: "2026-11-06" }]);
    // The window closes itself, so “Save and add another” can keep it (373).
    act(() => { spendDialog.last!.onOpenChange(false); });
    expect(spendDialog.last?.open).toBe(false);
  });

  it("offers Add spend from the ROAS tile when nothing has spend", () => {
    render(ready(dashboardReport({ spend: false })));
    expect(text()).toContain("No spend entered");
    click(buttons("About return on ad spend")[0]);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("No spend entered for these dates.");
    expect(text()).not.toContain("฿0.00×");
    click(buttons("Add spend")[0]);
    expect(spendDialog.last?.open).toBe(true);
    expect(spendDialog.last?.campaigns.map((c) => c.id)).toContain("c-fb-nov");
  });

  it("drills source → campaign with breadcrumbs, then opens the sales sheet", () => {
    render(ready());
    click(buttons(/^Facebook.*Show campaigns$/)[0]);
    expect(document.querySelector('nav[aria-label="Drill-down"]')?.textContent).toContain("All sources");
    click(buttons(/^Facebook · November escape.*Show links$/)[0]);
    expect(document.querySelector('nav[aria-label="Drill-down"]')?.textContent).toContain("Facebook · November escape");
    click(buttons(/^\/a1.*Show sales$/)[0]);
    expect(text()).toContain("2 sales with refunds reduced net by ฿9,600.");
    // /a1 is one of the campaign's two links: the list shows the whole campaign's ROAS, not /a1's net over the campaign's spend.
    expect(text()).toContain("Whole campaign ROAS 8.10× · ฿364,600 net ÷ ฿45,000 spend.");
    click(buttons("Open booking")[0]);
    expect(calls.stays).toHaveLength(1);
    expect(calls.stays[0]).toMatch(/^stay-/);
    click(buttons("All sources")[0]);
    expect(document.querySelector('nav[aria-label="Drill-down"]')).toBeNull();
  });

  it("explains that consented direct visits can convert despite an Unknown sales bucket", () => {
    render(ready());
    expect(text()).toContain("direct visits with tracking consent can count in overall booked rate");
    expect(text()).not.toContain("left out of conversion");
    click(buttons("About booked rate")[0]);
    const tip = document.querySelector('[role="tooltip"]')!;
    expect(tip.textContent).toContain("Visits that led to a paid web stay ÷ all tracked visits, direct ones included. Each visit counts once.");
    expect(tip.textContent).not.toContain("never in conversion");
  });

  it("links checkout orders to the order", () => {
    render(ready());
    click(document.querySelector('[role="tab"][id="breakdown-tab-link"]')!);
    click(buttons(/^\/q1.*Show sales$/)[0]);
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent?.includes("Open order"));
    expect(link?.getAttribute("href")).toMatch(/^\/admin\/receipt\/order-/);
  });

  it("says the coupon tab overlaps the others", () => {
    render(ready());
    click(document.querySelector('[role="tab"][id="breakdown-tab-coupon"]')!);
    expect(text()).toContain("don’t add these to other tables");
    expect(text()).toContain("DCNT-F1-20");
    expect(text()).toContain("Paid uses");
  });

  it("opens attribution options directly from the touch model label", () => {
    render(ready());
    const shortcut = buttons("Attribution · Last touch")[0];
    click(shortcut);
    expect(text()).toContain("Attribution");
    click(buttons("First touch")[0]);
    expect(shortcut.textContent).toBe("Attribution · First touch");
  });

  it("on a phone shows the total, then the channels as ranked bars that open in place, then the chart (87)", () => {
    const width = window.innerWidth;
    const { happyDOM } = window as unknown as { happyDOM: { setViewport: (viewport: { width: number }) => void } };
    happyDOM.setViewport({ width: 390 });
    try {
      render(ready());
      const bars = document.querySelector('[data-testid="channel-bars"]')!;
      const chart = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Net collected by source")!;
      const tile = [...document.querySelectorAll("span")].find((span) => span.textContent === "Tracked visits")!;
      const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      const hero = [...document.querySelectorAll("p")].find((p) => p.textContent === "Business total" || p.textContent?.startsWith("Tracked net")) ?? document.querySelector('[data-slot="stat"]')!;
      expect([before(hero, bars), before(bars, chart), before(chart, tile)]).toEqual([true, true, true]);
      const rows = [...bars.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
      const model = buildBreakdown(prepareReport(dashboardReport(), { property: "all", touch: "last" }), "source", [], { key: "net", dir: "desc" });
      expect(rows.map((row) => row.querySelector("[data-slot=channel]")!.textContent)).toEqual(model.rows.map((row) => row.name));
      expect(bars.textContent).not.toContain("Collected");
      click(rows[0]!);
      expect(rows[0]!.getAttribute("aria-expanded")).toBe("true");
      expect(bars.textContent).toContain("Collected");
      expect(bars.textContent).toContain("Booked rate");
      // They add up to the "Tracked net" above.
      const sum = () => [...document.querySelectorAll('[data-testid="channel-bars"] .money')].reduce((total, one) => total + Number(one.textContent!.replace(/[^\d.-]/g, "")), 0);
      const total = (of: typeof model, key: string) => of.totals.find((row) => row.key === key)!.net / 100;
      expect(sum()).toBeCloseTo(total(model, "tracked"), 0);
      expect(bars.textContent).not.toContain("Not from a link");
      // The breakdown below leaves those channels out, and "Show campaigns" goes on there.
      const below = document.getElementById("breakdown")!;
      const cards = () => [...below.querySelectorAll("li [data-drill-row]")].map((row) => row.getAttribute("data-drill-row"));
      for (const row of model.rows) expect(cards()).not.toContain(row.key);
      expect(cards()).toEqual(model.pinned.map((row) => row.key));
      expect(below.textContent).toContain("Channels are in the bars above.");
      click([...bars.querySelectorAll("button")].find((one) => one.textContent === "Show campaigns")!);
      expect(document.activeElement).toBe(document.getElementById("marketing-breakdown"));
      expect(below.textContent).toContain(`Campaigns for ${model.rows[0]!.name}`);
      expect(cards().length).toBeGreaterThan(0);
      // Finance reads "Business net" above them: the last line is what came from no link.
      act(() => root.render(null));
      const cash = dashboardReport({ basis: "cash" });
      render(ready(cash));
      const byCash = buildBreakdown(prepareReport(cash, { property: "all", touch: "last" }), "source", [], { key: "net", dir: "desc" });
      expect(document.querySelector('[data-testid="channel-bars"] li:last-child')!.textContent).toContain("Not from a link");
      expect(sum()).toBeCloseTo(total(byCash, "business"), 0);
    } finally {
      happyDOM.setViewport({ width });
    }
    act(() => root.render(null));
    render(ready());
    expect(document.querySelector('[data-testid="channel-bars"]')).toBeNull();
  });

  it("puts each metric explanation on its number and makes the tracking bar tappable (335, 350)", () => {
    render(ready());
    // Metric definitions sheet and button are gone.
    expect(buttons("Metric definitions")).toHaveLength(0);
    // Attribution rule lives inside the Attribution popover with the 30-day timeline (91, 350).
    click(buttons("Attribution · Last touch")[0]!);
    expect(text()).toContain("so never add them together");
    expect(buttons("About attribution")).toHaveLength(0);
    const timeline = document.querySelector('[data-slot="attribution-timeline"]');
    expect(timeline).not.toBeNull();
    // A real sale of these dates, by its reference and never by the guest's name.
    const sale = dashboardReport().sales.find((s) => s.kind === "stay" && s.first && s.last && s.first.linkId !== s.last.linkId)!;
    expect(timeline!.textContent).toContain(sale.ref);
    expect(timeline!.textContent).not.toContain(sale.label);
    // Pressing a part of the bar, or its line in the list, says what it counts.
    const line = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Net collected by tracking"] button')].find((b) => b.textContent?.startsWith("Tracked links"))!;
    act(() => document.querySelector<HTMLButtonElement>('[data-slot="tracking-bar"] button')!.click());
    expect(line.getAttribute("aria-pressed")).toBe("true");
    expect(text()).toContain("campaign link or a QR code scanned at checkout");
    // Pressing again hides it.
    click(line);
    expect(line.getAttribute("aria-pressed")).toBe("false");
  });

  it("moves the money between the first and the last link, and says Example when no sale has two (91)", () => {
    const base = dashboardReport();
    const open = (touch: "first" | "last", data = base) => {
      act(() => root.render(null));
      render(ready(data), { request: { ...DEFAULT_REQUEST(FIXTURE_TODAY), touch } });
      click(buttons(`Attribution · ${touch === "first" ? "First" : "Last"} touch`)[0]!);
      const timeline = document.querySelector('[data-slot="attribution-timeline"]')!;
      return { text: timeline.textContent!, chip: timeline.querySelector<HTMLElement>('[data-slot="money-chip"]')! };
    };
    const sale = base.sales.find((s) => s.kind === "stay" && s.first && s.last && s.first.linkId !== s.last.linkId)!;
    const last = open("last");
    expect(last.text).toContain(`credited to /${sale.last!.slug}, the last link opened, not to /${sale.first!.slug}`);
    expect(last.text).not.toContain("Example");
    // The same money the dashboard counts for that sale.
    expect(last.chip.textContent).toBe(formatMoney(sale.collected - sale.refunded));
    const first = open("first");
    expect(first.text).toContain(`credited to /${sale.first!.slug}, the first link opened`);
    expect(first.chip.style.left).not.toBe(last.chip.style.left);
    expect(open("last", { ...base, sales: base.sales.map((s) => ({ ...s, first: s.last })) }).text).toContain("Example");
  });

  it("asks for a new read when the basis changes", () => {
    render(ready());
    const finance = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "FinanceCash dates")!;
    click(finance);
    expect(calls.request).toEqual([{ ...DEFAULT_REQUEST(FIXTURE_TODAY), basis: "cash" }]);
  });

  it("shows the Finance tiles on a cash read", () => {
    render(ready(dashboardReport({ basis: "cash" })), { request: { ...DEFAULT_REQUEST(FIXTURE_TODAY), basis: "cash" } });
    for (const label of ["Collected", "Refunds", "First-payment sales", "Money in and out", "Business total"]) expect(text()).toContain(label);
    expect(text()).not.toContain("left out of conversion");
    expect(text()).toContain("฿38,400");
    expect(text()).not.toContain("Consented sessions");
  });

  it("keeps a 200-sale drill on its original cash snapshot and reveals 25 rows at a time", () => {
    const data = dashboardReport({ basis: "cash" });
    const template = data.sales.find((sale) => sale.last)!;
    const sales = Array.from({ length: 200 }, (_, index) => ({ ...template, id: `receipt-${index}` }));
    const range = { ...DEFAULT_REQUEST(FIXTURE_TODAY), basis: "cash" as const, breakdown: "link" as const };
    const report: ReportData = { ...data, asOf: Date.UTC(2026, 10, 9, 12), sales, events: sales.map((sale) => ({ saleId: sale.id, day: data.from, amount: 10000, kind: "payment" })) };
    render(ready(report), { request: range }, "viewer");
    click(buttons(/Show sales$/).find((button) => button.textContent?.includes(`/${template.last?.slug}`))!);
    const sheet = () => [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    expect(sheet().querySelectorAll("li")).toHaveLength(25);
    expect(sheet().textContent).toContain("Showing 25 of 200 sales");
    expect(sheet().textContent).toContain(formatDateTime(report.asOf));
    expect(sheet().textContent?.match(/Read-only sale details/g)).toHaveLength(1);
    expect(sheet().querySelector('a[href^="/admin/hotel"]')).toBeNull();
    const next = buttons("Show next 25 sales")[0];
    next.focus();
    click(next);
    expect(sheet().querySelectorAll("li")).toHaveLength(50);
    expect(document.activeElement).toBe(next);

    const newer = { ...report, asOf: report.asOf + 60_000, events: [...report.events, { saleId: sales[0].id, kind: "refund" as const, day: data.to, amount: 5000 }] };
    render(ready(newer), { request: range }, "viewer");
    expect(sheet().textContent).toContain(formatDateTime(report.asOf));
    expect(sheet().textContent).toContain("Showing 50 of 200 sales");
    expect(sheet().textContent).not.toContain(formatDateTime(newer.asOf));
    expect(sheet().textContent).not.toContain("with refunds reduced net");
    for (let index = 0; index < 6; index++) click(next);
    expect(sheet().querySelectorAll("li")).toHaveLength(200);
    expect(sheet().textContent).toContain("Showing 200 of 200 sales");
    expect(document.activeElement).toBe(next);
  });

  it.each(["admin", "manager", "finance", "marketer", "viewer"] as const)("applies the sales export policy for %s", async (role) => {
    const report = dashboardReport();
    const first = report.sales[0];
    first.label = "Private guest name";
    first.ref = "Private booking reference";
    render(ready(report), {}, role);
    click(buttons("Export CSV")[0]);
    const choice = [...document.querySelectorAll("label")].find((label) => label.textContent?.includes("All filtered sales"));
    click(choice!);
    const preview = document.querySelector('[data-testid="csv-preview"]')!;
    const columns = [...preview.querySelectorAll("th")].map((cell) => cell.textContent);
    const identifiable = role === "admin" || role === "manager" || role === "finance";
    expect(columns.includes("Id")).toBe(identifiable);
    expect(columns.includes("Guest or customer")).toBe(identifiable);
    expect(text()).toContain(identifiable ? "This export includes sale identifiers" : "This export contains operational fields only");
    const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:report");
    const anchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      click(buttons("Download CSV")[0]);
      const file = url.mock.calls[0]?.[0];
      if (!(file instanceof Blob)) throw new Error("The CSV download was not created.");
      const contents = await file.text();
      expect(contents.includes("Private guest name")).toBe(identifiable);
      expect(contents.includes("Private booking reference")).toBe(identifiable);
      expect(contents.includes("Kind,Id,Reference,Guest or customer")).toBe(identifiable);
    } finally {
      anchor.mockRestore();
      url.mockRestore();
    }
  });

  it("moves the date inspector with ArrowDown and ArrowUp and updates its totals", () => {
    const data = dashboardReport({ basis: "cash" });
    const first = data.sales[0];
    const report: ReportData = { ...data, sales: [first], events: [{ saleId: first.id, kind: "payment", day: data.from, amount: 101 }] };
    render(ready(report), { request: { ...DEFAULT_REQUEST(FIXTURE_TODAY), basis: "cash" } });
    click(buttons("Inspect dates")[0]);
    const chart = document.querySelector('[aria-labelledby="chart-title"]')!;
    const select = chart.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
    const total = () => chart.querySelector('[role="status"]')?.textContent;
    expect(select.value).toBe(data.from);
    expect(total()).toContain("฿1.01");
    act(() => { select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); });
    expect(select.value).not.toBe(data.from);
    expect(total()).toBe("Total ฿0");
    act(() => { select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); });
    expect(select.value).toBe(data.from);
    expect(total()).toContain("฿1.01");
  });

  it("keeps fractional signed Finance values when rendering the chart's data table", () => {
    const data = dashboardReport({ basis: "cash" });
    const first = data.sales[0];
    const report: ReportData = { ...data, sales: [first], events: [
      { saleId: first.id, kind: "payment", day: data.from, amount: 101 },
      { saleId: first.id, kind: "refund", day: data.to, amount: 1 },
    ] };
    render(ready(report), { request: { ...DEFAULT_REQUEST(FIXTURE_TODAY), basis: "cash" } });
    const chart = document.querySelector('[aria-labelledby="chart-title"]')!;
    const chartButton = (label: string) => [...chart.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!;
    click(chartButton("Net"));
    click(chartButton("Show as table"));
    expect(chart.textContent).toContain("฿1.01");
    expect(chart.textContent).toContain("-฿0.01");
  });

  it("offers campaign setup when the report has no active spend campaign", () => {
    const report = dashboardReport({ spend: false });
    render(ready({ ...report, campaigns: report.campaigns.map((campaign) => ({ ...campaign, status: "paused" })) }));
    expect(buttons("Add spend")).toHaveLength(0);
    expect([...document.querySelectorAll("a")].some((a) => a.textContent === "Review campaigns")).toBe(true);
  });

  it("previews the CSV in the export dialog", () => {
    render(ready());
    click(buttons("Export CSV")[0]);
    const preview = document.querySelector('[data-testid="csv-preview"]')!;
    expect([...preview.querySelectorAll("th")].slice(0, 2).map(cell => cell.textContent)).toEqual(["Row", "Source"]);
    expect(preview.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(document.querySelector("details:has(summary)")?.textContent).toBeDefined();
    expect(text()).toContain("# Time zone: Asia/Bangkok");
  });

  it("shows loading, error with retry, first run, empty range, truncated and non-THB states", () => {
    render({ status: "loading" });
    expect(text()).toContain("Loading marketing results");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Updating…");
    expect(document.querySelector('[aria-label="Report results"]')?.getAttribute("aria-busy")).toBe("true");

    render({ status: "error", message: "Server timed out." });
    expect(text()).toContain("Couldn’t load marketing results");
    click(buttons("Try again")[0]);
    expect(calls.retry).toBe(1);

    render(ready(firstRunReport()));
    expect(text()).toContain("No marketing activity in the selected dates");
    expect(document.querySelector('a[href="/admin/marketing/campaigns"]')).not.toBeNull();

    render(ready(emptyRangeReport()));
    expect(text()).toContain("No sales or tracked visits in these dates.");
    render(ready({ ...emptyRangeReport(), basis: "cash" }));
    expect(text()).toContain("No payments or refunds in these dates.");

    // Spend with no sales yet is a result, not an empty range.
    const empty = emptyRangeReport();
    render(ready({ ...empty, spend: [{ id: "sp-only" as import("convex/_generated/dataModel").Id<"marketingSpend">, campaignId: "c-fb-nov" as import("convex/_generated/dataModel").Id<"marketingCampaigns">, amount: 1000000, from: empty.from, to: empty.to }] }));
    expect(text()).not.toContain("No sales or tracked visits");
    expect(text()).toContain("0.00×");

    render(ready(dashboardReport({ truncated: true, nonThb: 3 })));
    // Two notes fold into one line that leads with the most important one.
    expect(text()).toContain("2 notes·These figures are incomplete");
    expect(text()).not.toContain("3 sales in another currency are left out");
    click(buttons(/^2 notes/)[0]);
    expect(text()).toContain("3 sales in another currency are left out");
  });

  describe("before the first campaign or link", () => {
    const sale = (overrides: Partial<ReportSale>): ReportSale => ({
      kind: "stay",
      id: "stay-x",
      label: "Anna Weber",
      propertyId: PROPERTIES[0].id,
      channel: "web",
      bucket: "unknown",
      createdDay: "2026-10-20",
      paidDay: "2026-10-20",
      paid: true,
      collected: 0,
      refunded: 0,
      discount: 0,
      ...overrides,
    });
    const exportButton = () => buttons("Export CSV")[0];
    const onboardingOnly = "No marketing activity in the selected dates";
    const baht = (n: number) => `฿${(n / 100).toLocaleString("en-US")}`;

    it("shows the business totals and export, with setup guidance alongside", () => {
      const report = untrackedReport();
      expect(report.sales.length).toBeGreaterThan(0);
      render({ status: "ready", report, refreshError: "Server timed out." });
      expect(text()).toContain("Couldn’t update the figures");
      expect(text()).not.toContain(onboardingOnly);
      expect(text()).toContain("Business total");
      expect(text()).toContain("Not tracked");
      expect(text()).toContain("No campaigns or links yet");
      expect(document.querySelector('a[href="/admin/marketing/campaigns"]')).not.toBeNull();
      expect(document.querySelector('a[href="/admin/marketing/links"]')).not.toBeNull();

      // The CSV's business total is the figure on screen.
      const net = businessTotals(prepareReport(report, { property: "all", touch: "last" })).all.net;
      expect(net).toBeGreaterThan(0);
      expect(text()).toContain(baht(net));
      expect(exportButton().disabled).toBe(false);
      click(exportButton());
      const preview = document.querySelector('[data-testid="csv-preview"]')!;
      const total = [...preview.querySelectorAll<HTMLTableRowElement>("tbody tr")].find((row) => row.cells[1]?.textContent === "Business total");
      expect(total?.cells[preview.querySelectorAll("th").length - 3].textContent).toBe(String(net / 100));
    });

    it("counts a Finance range with only a refund as activity", () => {
      const report: ReportData = {
        ...untrackedReport({ basis: "cash" }),
        sales: [sale({ id: "stay-r", createdDay: "2026-09-20", paidDay: "2026-09-20", collected: 480000, refunded: 480000 })],
        events: [{ saleId: "stay-r", kind: "refund", day: "2026-10-20", amount: 480000 }],
      };
      render(ready(report), { request: { ...DEFAULT_REQUEST(FIXTURE_TODAY), basis: "cash" } });
      expect(text()).not.toContain(onboardingOnly);
      expect(text()).toContain("Business total");
      expect(text()).toContain("฿4,800");
      expect(exportButton().disabled).toBe(false);
    });

    it("counts a coupon-only, zero-net sale as activity", () => {
      const report: ReportData = { ...untrackedReport(), sessions: [], sales: [sale({ kind: "order", id: "order-c", propertyId: undefined, channel: "pos", bucket: "staff", collected: 0, discount: 50000 })] };
      render(ready(report));
      expect(text()).not.toContain(onboardingOnly);
      expect(text()).toContain("Business total");
      expect(exportButton().disabled).toBe(false);
    });

    it("describes no activity in the selected dates with independent setup guidance", () => {
      render(ready(firstRunReport()));
      expect(text()).toContain(onboardingOnly);
      expect(text()).not.toContain("Business total");
      expect(exportButton().disabled).toBe(true);
    });

    it("says a property has no sales instead of showing the welcome when only the filter is empty", async () => {
      const report = { ...untrackedReport(), properties: [...PROPERTIES, { id: "prop-empty" as ReportData["properties"][number]["id"], name: "Quiet Villa" }] };
      render(ready(report));
      const trigger = document.querySelector<HTMLElement>('[aria-label="Property"]')!;
      await act(async () => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      const option = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.includes("Quiet Villa"))!;
      await act(async () => void option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      expect(text()).toContain("No sales for Quiet Villa in these dates.");
      expect(text()).not.toContain(onboardingOnly);
      expect(text()).toContain("No campaigns or links yet");
    });

    it("shows a finance or viewer role the figures and who to ask, without setup actions", () => {
      render(ready(untrackedReport()), {}, "finance");
      expect(text()).toContain("Business total");
      expect(text()).toContain("No campaigns or links yet");
      expect(text()).toContain("Ask a manager to set up campaigns and links");
      expect([...document.querySelectorAll("a")].some((a) => /Create a campaign|Make a link/.test(a.textContent ?? ""))).toBe(false);
    });

    it("treats a visit-only range as activity, without claiming sales", () => {
      const report: ReportData = { ...untrackedReport(), sales: [], events: [] };
      expect(report.sessions.length).toBeGreaterThan(0);
      render(ready(report));
      expect(text()).not.toContain(onboardingOnly);
      expect(text()).toContain("Tracked visits3,120");
      expect(text()).not.toContain("No sales or tracked visits in these dates.");
      expect(text()).toContain("No campaigns or links yet");
    });
  });

  it("never calls an incomplete read with no rows empty", () => {
    for (const report of [{ ...firstRunReport(), truncated: true }, { ...emptyRangeReport(), truncated: true }]) {
      render(ready(report));
      expect(text()).toContain("These figures are incomplete");
      expect(text()).not.toContain("No sales or tracked visits in these dates.");
      expect(text()).not.toContain("No marketing activity in the selected dates");
      expect(text()).toContain("may still have sales");
      // Its CSV says it is incomplete, so it can still be exported.
      expect(buttons("Export CSV")[0].disabled).toBe(false);
    }
    render(ready({ ...emptyRangeReport(), basis: "cash", truncated: true }));
    expect(text()).not.toContain("No payments or refunds in these dates.");
  });

  it("exposes refresh progress alongside previous figures", () => {
    render({ status: "ready", report: dashboardReport(), refreshing: true });
    expect(document.querySelector('[role="status"]')?.textContent).toMatch(/^Updating… · showing figures from .+\d\d:\d\d$/);
    expect(document.querySelector('[aria-label="Report results"]')?.getAttribute("aria-busy")).toBe("true");
    render(ready());
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Updated");
    expect(document.querySelector('[aria-label="Report results"]')?.getAttribute("aria-busy")).toBe("false");
  });

  it("says whose figures are on screen while other dates load, and exports nothing under the wrong dates", () => {
    const report = dashboardReport();
    render({ status: "ready", report, refreshing: true }, { request: { ...DEFAULT_REQUEST(FIXTURE_TODAY), range: { preset: "custom", from: "2026-08-01", to: "2026-08-31" } } });
    expect(document.querySelector('[role="status"]')?.textContent).toMatch(/^Loading .*Aug.*These figures are for .*Oct.*Nov/);
    // The heading names the dates of the figures; the picker names the dates asked for.
    expect(document.querySelector('[aria-label="Report scope"] strong')?.textContent).not.toContain("Aug");
    expect(text()).toContain("฿1,515,900");
    expect(document.querySelector('[aria-label="Report results"]')?.className).toContain("opacity-60");
    expect(buttons("Export CSV")[0].disabled).toBe(true);
  });

  it("keeps the figures on screen when a refresh fails", () => {
    render({ status: "ready", report: dashboardReport(), refreshError: "Server timed out." });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t update the figures");
    expect(text()).toMatch(/Server timed out\. These are the figures as of 7 Nov( 2026)?, 06:00\./);
    expect(text()).toContain("฿1,515,900");
    click(buttons("Try again")[0]);
    expect(calls.retry).toBe(1);
  });

  it("expands secondary metric definitions in place under each metric at phone width", () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query === "(width < 40rem)",
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
    try {
      render(ready());
      const list = document.querySelector('[data-slot="secondary-metrics"]')!;
      expect(list.querySelectorAll('[data-slot="stat"]')).toHaveLength(5);

      const paidButton = buttons("About paid bookings")[0];
      const roasButton = buttons("About return on ad spend")[0];
      expect(paidButton.getAttribute("aria-expanded")).toBe("false");
      const paidDefId = paidButton.getAttribute("aria-controls")!;
      const paidDef = document.getElementById(paidDefId)!;
      expect(paidDef.hidden).toBe(true);
      expect(paidButton.closest('[data-slot="stat"]')?.contains(paidDef)).toBe(true);

      click(paidButton);
      expect(paidButton.getAttribute("aria-expanded")).toBe("true");
      expect(paidDef.hidden).toBe(false);
      expect(paidDef.textContent).toContain("132 of 179 paid stays came from tracked links");
      expect(document.querySelector('[role="tooltip"]')).toBeNull();

      click(roasButton);
      expect(roasButton.getAttribute("aria-expanded")).toBe("true");
      const roasDef = document.getElementById(roasButton.getAttribute("aria-controls")!)!;
      expect(roasDef.hidden).toBe(false);
      expect(roasDef.textContent).toMatch(/2 campaigns with spend/);
      // Opening a second metric definition keeps the first one open in place.
      expect(paidDef.hidden).toBe(false);

      click(paidButton);
      expect(paidButton.getAttribute("aria-expanded")).toBe("false");
      expect(paidDef.hidden).toBe(true);
    } finally {
      matchMedia.mockRestore();
    }
  });
  it("compares a range reaching today through yesterday, and says so", () => {
    const compared = () => document.querySelector('[data-slot="compared-with"]')?.textContent ?? "";
    // Whole days (the range ends yesterday): against the 30 days before.
    render(ready(), { previous: previousPeriodReport() });
    expect(compared()).toMatch(/^Change vs 8 Sep/);
    expect(document.querySelectorAll('[data-slot="period-change"]').length).toBeGreaterThan(3);
    click(buttons("About the change")[0]);
    const tip = () => [...document.querySelectorAll('[role="tooltip"]')].map((t) => t.textContent).join(" ");
    expect(tip()).toContain("On sale dates, the later period has had less time for its bookings to be paid");
    expect(tip()).not.toContain("Today isn’t over");
    // The same range seen on its last day: 8 Oct–5 Nov against the 29 days before.
    const ending = { ...previousPeriodReport(), from: "2026-09-09" };
    render(ready(), { previous: ending, today: "2026-11-06" });
    expect(compared()).toMatch(/^Change to yesterday: 8 Oct.*5 Nov 2026 vs 9 Sep.*7 Oct 2026/);
    expect(document.querySelectorAll('[data-slot="period-change"]').length).toBeGreaterThan(3);
    click(buttons("About the change")[0]);
    expect(tip()).toContain("Today isn’t over, so both periods end yesterday");
    // A previous read for other dates is not compared.
    render(ready(), { previous: previousPeriodReport(), today: "2026-11-06" });
    expect(compared()).toBe("");
    expect(document.querySelectorAll('[data-slot="period-change"]')).toHaveLength(0);
    // A range of just today has no whole day yet.
    render(ready({ ...dashboardReport(), from: "2026-11-06" }), { today: "2026-11-06" });
    expect(compared()).toBe("No change shown until today is over");
    // Finance (cash dates) leaves the sale-dates caveat out.
    render(ready(dashboardReport({ basis: "cash" })), { request: { ...DEFAULT_REQUEST(FIXTURE_TODAY), basis: "cash" }, previous: previousPeriodReport({ basis: "cash" }) });
    click(buttons("About the change")[0]);
    expect(tip()).not.toContain("On sale dates");
  });
});
