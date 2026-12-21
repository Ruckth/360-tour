import type { ReportData } from "convex/shared/marketingReport";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { DashboardView, initialRequest, type ReportRequest, type ReportState } from "@/components/admin/marketing/dashboard/DashboardView";
import { dashboardReport, FIXTURE_AS_OF, FIXTURE_TODAY, firstRunReport, untrackedReport } from "./marketing-dashboard-data";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { HeardFrom } from "convex/shared/heardFrom";
import "@/app.css";

/*
 * Release 3b marketing dashboard on fixture data (marketing-dashboard-data.ts, from kit/data.md).
 *   case=normal | first-run | untracked (sales, no campaigns yet) | loading | error | no-spend | refunds (Finance view) | negative-net | truncated
 *        | told-staff (desk "Heard from" answers in their own row) | told-staff-answers (that row drilled into its answers)
 *   theme=dark   dark app theme (light otherwise)
 * Calls the dashboard makes are recorded on document.body.dataset for the spec.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const scenario = params.get("case") ?? "normal";

function reportFor(request: ReportRequest): ReportData {
  if (scenario === "first-run") return firstRunReport();
  if (scenario === "untracked") return { ...untrackedReport({ basis: request.basis }), from: request.range.from, to: request.range.to };
  const base = dashboardReport({ basis: request.basis, spend: scenario !== "no-spend", truncated: scenario === "truncated", nonThb: scenario === "truncated" ? 2 : 0 });
  if (scenario === "negative-net") {
    // Two sources collect income; the other two refund sales paid before this period.
    const tracked = base.sales.find((sale) => sale.bucket === "tracked")!;
    const unknown = base.sales.find((sale) => sale.bucket === "unknown")!;
    const staff = { ...base.sales.find((sale) => sale.bucket === "staff")!, paidDay: "2026-10-01" };
    const messaging: ReportData["sales"][number] = { ...staff, id: "messaging-refund", bucket: "messaging", channel: "messaging" };
    return { ...base, from: request.range.from, to: request.range.to,
      sales: [tracked, unknown, staff, messaging],
      events: [
        { saleId: tracked.id, day: base.to, kind: "payment", amount: 100000 },
        { saleId: unknown.id, day: base.to, kind: "payment", amount: 200000 },
        { saleId: staff.id, day: base.to, kind: "refund", amount: 300000 },
        { saleId: messaging.id, day: base.to, kind: "refund", amount: 50000 },
      ],
    };
  }
  if (scenario === "told-staff" || scenario === "told-staff-answers") {
    // Five of the six desk stays and three untracked web or chat stays had their "Heard from" recorded.
    const answers: HeardFrom[] = ["walk_in", "phone", "phone", "friend", "line"];
    const webAnswers: HeardFrom[] = ["google", "instagram", "phone"];
    let desk = 0;
    let web = 0;
    const sales = base.sales.map((sale) => {
      const answer = sale.kind !== "stay" ? undefined : sale.bucket === "staff" ? answers[desk++] : sale.bucket === "unknown" && web < webAnswers.length ? webAnswers[web++] : undefined;
      return answer ? { ...sale, bucket: "told" as const, heardFrom: answer } : sale;
    });
    return { ...base, sales, from: request.range.from, to: request.range.to };
  }
  return { ...base, from: request.range.from, to: request.range.to };
}

function record(key: string, value: unknown) {
  const list = JSON.parse(document.body.dataset[key] ?? "[]");
  document.body.dataset[key] = JSON.stringify([...list, value]);
}

function Fixture() {
  const [request, setRequest] = useState<ReportRequest>(() => ({ ...initialRequest(FIXTURE_TODAY), basis: ["refunds", "negative-net"].includes(scenario) ? "cash" : "cohort" }));
  const state: ReportState =
    scenario === "loading"
      ? { status: "loading" }
      : scenario === "error"
        ? { status: "error", message: "The report service didn’t answer in time." }
        : { status: "ready", report: reportFor(request) };
  return (
    <main className="min-h-dvh bg-background text-foreground">
      {/* AdminShell supplies the page heading on the dashboard route. */}
      <h1 className="sr-only">Marketing</h1>
      <DashboardView
        request={request}
        onRequestChange={(next) => {
          record("requests", next);
          setRequest(next);
        }}
        state={state}
        onRetry={() => record("retries", 1)}
        today={FIXTURE_TODAY}
        campaignsHref="#campaigns"
        linksHref="#links"
        orderHref={(id) => `#order-${id}`}
        onOpenStay={(id) => record("stays", id)}
        onSaveSpend={async (draft) => record("spend", draft)}
        now={FIXTURE_AS_OF}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<ConfirmProvider><Fixture /></ConfirmProvider>);

// told-staff-answers opens on the Told staff row drilled into its answers, as one tap on it does.
if (scenario === "told-staff-answers") {
  const open = () => {
    const row = [...document.querySelectorAll<HTMLButtonElement>("[data-drill-row='told:told']")].find((el) => el.getClientRects().length);
    if (!row) return void setTimeout(open, 50);
    row.click();
    document.getElementById("breakdown")?.scrollIntoView({ block: "start" });
  };
  open();
}
