// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { costTotal } from "convex/shared/profitability";
import { buildWaterfallSteps, ProfitWaterfall, ServiceProfitBarList, VisitDayDiagram, visitDaySteps } from "@/components/admin/profitability/ProfitVisuals";
import type { Href, Report } from "@/components/admin/profitability/report-model";
import { withSearch } from "@/platform/href";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeHref: Href = (detail, updates) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(updates)) if (v) params.set(k, v);
  return withSearch(detail ? "/admin/marketing/profitability/transactions" : "/admin/marketing/profitability", params);
};

function sampleReport(overrides: Partial<Report> = {}): Report {
  const breakdown: Report["breakdown"] = [
    { id: "svc-thai", name: "Thai massage", count: 10, revenue: 14_080_000, coveredRevenue: 14_080_000, missingCount: 0, costs: { staff: 3_840_000, materials: 640_000, tools: 192_000 }, gross: 9_408_000 },
    { id: "svc-transfer", name: "Airport transfer", count: 5, revenue: 4_180_000, coveredRevenue: 3_610_000, missingCount: 2, costs: { staff: 1_320_000, materials: 0, tools: 660_000 }, gross: 1_630_000 },
    { id: "svc-spa", name: "Herbal compress", count: 3, revenue: 600_000, coveredRevenue: 0, missingCount: 3, costs: { staff: 0, materials: 0, tools: 0 }, gross: null },
  ];
  return {
    asOf: Date.UTC(2026, 11, 1, 3, 15),
    health: { ready: true, updating: 0, late: [], fixes: [] },
    summary: {
      revenue: 18_860_000,
      coveredRevenue: 17_690_000,
      missingCount: 5,
      count: 18,
      costs: { staff: 5_160_000, materials: 640_000, tools: 852_000 },
      gross: 11_038_000,
      net: null,
      ltv: null,
      cac: null,
      customerCount: 15,
      newCount: 4,
      lifetime: 0,
      spend: 5_890_000,
      unmappedSpend: 1_245_000,
      anonymous: 1,
    },
    breakdown,
    expenses: [
      { kind: "Marketing", amount: -5_890_000 },
      { kind: "Unmapped spend", amount: -1_245_000 },
    ],
    excludedCurrency: 0,
    missingMonths: ["2026-11"],
    unmappedMonths: ["2026-11"],
    services: [],
    sources: [],
    detail: null,
    ...overrides,
  };
}

describe("Profitability drawn visuals (90, 93, 340)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  /** Each step starts where the one before it ended: covered sales, then every cost, then gross, then every expense. */
  function expectConnected(report: Report) {
    const steps = buildWaterfallSteps(report, false, makeHref);
    let running = report.summary.missingCount ? report.summary.coveredRevenue : report.summary.revenue;
    for (const step of steps) {
      if (step.kind === "minus" || step.kind === "plus") {
        expect([step.start, step.end]).toEqual([Math.min(running, running + step.amount!), Math.max(running, running + step.amount!)]);
        running += step.amount!;
      } else if (step.key !== "sales" && step.amount !== null) expect(step.amount).toBe(running);
    }
    return steps;
  }

  it("the steps add up to the gross profit, and net profit stays an empty striped place (93)", () => {
    const report = sampleReport();
    const steps = expectConnected(report);
    expect(steps.map((step) => step.label)).toEqual(["Sales", "Staff", "Materials", "Tools", "Gross profit", "Marketing", "Unmapped spend", "Net profit"]);
    // The striped end of the sales bar is the sales whose costs are not known; the costs start left of it.
    expect(steps[0]).toMatchObject({ amount: report.summary.revenue, uncovered: report.summary.revenue - report.summary.coveredRevenue });
    expect(steps.at(-1)).toMatchObject({ kind: "missing", amount: null });
    act(() => root.render(createElement(ProfitWaterfall, { report, narrowed: false, href: makeHref })));
    expect(host.querySelectorAll('[data-missing="true"]')).toHaveLength(2);
    expect([...host.querySelectorAll("li")].at(-1)!.textContent).toBe("Net profitUnclassified spendUnavailable");
  });

  it("with everything known the steps end at the net profit (93)", () => {
    const base = sampleReport();
    const costs = costTotal(base.summary.costs);
    const report = sampleReport({
      summary: { ...base.summary, coveredRevenue: base.summary.revenue, missingCount: 0, gross: base.summary.revenue - costs, net: base.summary.revenue - costs - 5_000_000 + 1_000_000, unmappedSpend: 0 },
      expenses: [{ kind: "Marketing", amount: -5_000_000 }, { kind: "Other income", amount: 1_000_000 }],
      missingMonths: [], unmappedMonths: [],
    });
    expect(expectConnected(report).at(-1)).toMatchObject({ key: "net", amount: report.summary.net });
    act(() => root.render(createElement(ProfitWaterfall, { report, narrowed: false, href: makeHref })));
    expect(host.querySelector("[data-missing]")).toBeNull();
    expect(host.textContent).toContain("+฿10,000");
  });

  it("with refunds only, the sales bar goes the other way instead of vanishing (93)", () => {
    const base = sampleReport();
    const report = sampleReport({ summary: { ...base.summary, revenue: -150_000, coveredRevenue: -150_000, missingCount: 0, costs: { staff: 0, materials: 0, tools: 0 }, gross: -150_000 }, expenses: [] });
    expect(expectConnected(report)[0]).toMatchObject({ start: -150_000, end: 0 });
  });

  it("a service's bar shows its cost part, and a missing cost is a tag and never ฿0 (90)", () => {
    const report = sampleReport();
    act(() => root.render(createElement(ServiceProfitBarList, { rows: report.breakdown, href: makeHref })));
    const [thai, transfer, spa] = [...host.querySelectorAll<HTMLElement>('ul[aria-label="Revenue and costs by service"] > li')];
    const width = (row: HTMLElement, part: string) => Number.parseFloat(row.querySelector<HTMLElement>(`[data-segment="${part}"]`)?.style.width ?? "0");
    expect(width(thai!, "cost")).toBeCloseTo((4_672_000 / 14_080_000) * 100);
    expect(thai!.textContent).toContain("Gross profit ฿94,080");
    expect(thai!.textContent).not.toContain("Cost missing");
    expect(transfer!.textContent).toContain("Cost missing · 2");
    expect(width(transfer!, "missing")).toBeCloseTo((570_000 / 4_180_000) * 100);
    expect(width(spa!, "missing")).toBe(100);
    expect(spa!.textContent).toContain("Cost missing · 3");
    expect(spa!.textContent).toContain("Unavailable");
    expect(spa!.textContent).not.toMatch(/฿0(?!\d)/);
  });

  it("a package counts on each visit, and a refund takes its visit away (340)", () => {
    const steps = visitDaySteps("2026-11");
    const counted = steps.filter((step) => step.kind === "plus" || step.kind === "minus");
    expect(counted.map((step) => step.amount)).toEqual([150_000, 150_000, 150_000, -150_000]);
    expect(steps.find((step) => step.key === "revenue")!.amount).toBe(counted.reduce((sum, step) => sum + step.amount!, 0));
    act(() => root.render(createElement(VisitDayDiagram, { missingMonths: ["2026-11"] })));
    expect(host.textContent).toContain("Example");
    expect(host.textContent).toContain("Revenue฿3,000");
    expect(host.textContent).toContain("2026-11 accounts missing");
  });
});
