import type { ReportData } from "convex/shared/marketingReport";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { DashboardView, initialRequest, type ReportRequest, type ReportState } from "@/components/admin/marketing/dashboard/DashboardView";
import { dashboardParams, dashboardRequest } from "@/components/admin/marketing/dashboard/dashboard-url";
import { dashboardReport, FIXTURE_AS_OF, FIXTURE_FROM, FIXTURE_TODAY, firstRunReport, previousPeriodReport, PROPERTIES, untrackedReport } from "./marketing-dashboard-data";
import { GivenAwayView } from "@/components/admin/marketing/dashboard/GivenAway";
import { BookedThroughNightsView } from "@/components/admin/marketing/dashboard/BookedThroughNights";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { HeardFrom } from "convex/shared/heardFrom";
import "@/app.css";
import { GIVEN_AWAY } from "./given-away-data";

/*
 * Release 3b marketing dashboard on fixture data (marketing-dashboard-data.ts, from kit/data.md).
 *   case=normal | first-run | untracked (sales, no campaigns yet) | loading | error | no-spend | refunds (Finance view) | negative-net | truncated
 *        | told-staff (desk "Heard from" answers in their own row) | told-staff-answers (that row drilled into its answers)
 *     | compare (each figure's change against the 30 days before) | compare-finance (the same on the Finance view)
 *     | compare-today (dates that run to today: the change compares both periods through yesterday)
 *     | notes (three notes folded into one line) | notes-open (the same, opened)
 *     | booked-through (nights and money by where each stay was booked) | booked-through-none | booked-through-many (too many stays for one table)
 *     | given-away (Finance, with what was given away and by whom)
 *   scenario=…   the same as case=
 *   breakdown=campaign&campaign=c-fb-nov | breakdown=link&link=l-a1 | breakdown=source&source=facebook…
 *                the dashboard opened from another page's link: the breakdown already drilled, the
 *                scope kept in the address as on the real route
 *   theme=dark   dark app theme (light otherwise)
 * Calls the dashboard makes are recorded on document.body.dataset for the spec.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const scenario = params.get("scenario") ?? params.get("case") ?? "normal";
/** Opened from another page's deep link: the scope lives in the address, as on the real route. */
const fromAddress = params.has("breakdown");
const notes = scenario === "notes" || scenario === "notes-open";

function reportFor(request: ReportRequest): ReportData {
  if (scenario === "first-run") return firstRunReport();
  if (scenario === "untracked") return { ...untrackedReport({ basis: request.basis }), from: request.range.from, to: request.range.to };
  const base = dashboardReport({ basis: request.basis, spend: scenario !== "no-spend", truncated: scenario === "truncated" || notes, nonThb: scenario === "truncated" || notes ? 2 : 0 });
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

/** Out of order on purpose: the table puts the most nights first and "Not noted" last. */
const BOOKED_THROUGH = scenario === "booked-through-many" ? null : { otherMoney: scenario === "booked-through" ? 1 : 0, rows: scenario !== "booked-through" ? [] : [
  { through: null, stays: 9, nights: 41, received: 12_300_000 }, { through: "airbnb" as const, stays: 4, nights: 13, received: 0 }, { through: "agent" as const, agent: "Sun Trips", stays: 2, nights: 6, received: 5_400_000 },
  { through: "agent" as const, stays: 1, nights: 2, received: 1_800_000 }, { through: "direct" as const, stays: 12, nights: 38, received: 45_600_000 }, { through: "line" as const, stays: 3, nights: 7, received: 6_150_050 },
] };

function record(key: string, value: unknown) {
  const list = JSON.parse(document.body.dataset[key] ?? "[]");
  document.body.dataset[key] = JSON.stringify([...list, value]);
}

function firstRequest(): ReportRequest {
  const local = { ...initialRequest(FIXTURE_TODAY), basis: ["refunds", "negative-net", "compare-finance", "given-away"].includes(scenario) ? "cash" as const : "cohort" as const };
  if (fromAddress) return dashboardRequest(params, FIXTURE_TODAY, local);
  if (scenario === "compare-today") return { ...local, range: { preset: "custom", from: FIXTURE_FROM, to: FIXTURE_TODAY } };
  return notes ? { ...local, property: PROPERTIES[2].id } : local;
}

function Fixture() {
  const [request, setRequest] = useState<ReportRequest>(firstRequest);
  // notes-open: the folded notes, opened as a click on their line would.
  useEffect(() => {
    if (scenario !== "notes-open") return;
    const fold = [...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((button) => /^\d+ notes/.test(button.textContent ?? ""));
    fold?.click();
  }, []);
  const previous = ["compare", "compare-finance", "compare-today"].includes(scenario) ? previousPeriodReport({ basis: request.basis }) : undefined;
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
          // The route keeps the scope in the address; so does this page when it was opened from one.
          if (fromAddress) {
            const address = dashboardParams(next);
            for (const key of ["theme", "scenario", "case"]) if (params.has(key)) address.set(key, params.get(key)!);
            history.replaceState(null, "", `?${address}`);
          }
        }}
        state={state}
        previous={previous}
        onRetry={() => record("retries", 1)}
        today={FIXTURE_TODAY}
        campaignsHref="#campaigns"
        linksHref="#links"
        orderHref={(id) => `#order-${id}`}
        onOpenStay={(id) => record("stays", id)}
        onSaveSpend={async (draft) => record("spend", draft)}
        now={FIXTURE_AS_OF}
        givenAway={scenario.startsWith("given-away") ? () => <GivenAwayView given={GIVEN_AWAY} orderHref={(id) => `#order-${id}`} onOpenStay={(id) => record("stays", id)} /> : undefined}
        bookedThrough={scenario.startsWith("booked-through") ? () => <BookedThroughNightsView answer={BOOKED_THROUGH} /> : undefined}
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
