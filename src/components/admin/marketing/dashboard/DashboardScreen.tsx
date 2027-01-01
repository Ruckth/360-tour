import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNow } from "@/lib/staff-bookings";
import { receiptPath } from "@/components/checkout/checkout-source";
import type { AdminProperty } from "../../admin-bookings-shared";
import { adminMarketingPath } from "../../admin-routes";
import { LazyBookingSheet } from "../../lazy-booking-sheet";
import { AudiencesCard } from "../AudiencesCard";
import { SalesOnly, useMarketingAccess } from "../MarketingAccess";
import { realPictures } from "convex/shared/pictures";
import { resortTodayIso } from "convex/shared/time";
import { useKeptAnswers } from "@/shared/convex/kept-queries";
import { errorText } from "@/shared/format/errors";
import type { ReportData } from "convex/shared/marketingReport";
import { dashboardParams, dashboardRequest } from "./dashboard-url";
import { DashboardView, initialRequest, type ReportRequest, type ReportState } from "./DashboardView";
import { BookedThroughNights } from "./BookedThroughNights";
import { GivenAway } from "./GivenAway";
import { comparisonWindow } from "./period-change";
import { presetRange } from "./report-model";

export { dashboardRequest } from "./dashboard-url";

/**
 * The dashboard wired to Convex. The report is a one-off read (not a subscription): it's the
 * largest read in the admin, so it runs when the dates or basis change, after a spend change, or on
 * Refresh, and the page shows its as-of time. The range starts where this device left it.
 */
const READ_AGAIN_MS = 5_000;
type DashboardScreenProps = { search?: URLSearchParams; onScopeChange?: (params: URLSearchParams) => void };

export function DashboardScreen(props: DashboardScreenProps = {}) {
  const access = useMarketingAccess();
  return <SalesOnly><DashboardRead key={`${access.email}:${access.role}`} {...props} /></SalesOnly>;
}

function DashboardRead({ search, onScopeChange }: DashboardScreenProps) {
  const access = useMarketingAccess();
  const convex = useConvex();
  const today = resortTodayIso(useNow());
  const [localRequest, setLocalRequest] = useState(() => initialRequest(today));
  const request = search ? dashboardRequest(search, today, localRequest) : localRequest;
  function setRequest(next: ReportRequest) {
    if (onScopeChange) onScopeChange(dashboardParams(next));
    else setLocalRequest(next);
  }
  const [nonce, setNonce] = useState(0);
  const kept = useKeptAnswers<ReportData>("marketing report");
  const [stay, setStay] = useState<Id<"bookings"> | null>(null);
  const saveSpend = useMutation(api.marketing.report.saveSpend);
  const properties = useQuery(api.catalog.properties.adminList, access.role === "admin" && stay ? {} : "skip");

  // A preset follows the calendar: when the Bangkok day changes, its dates move on and the report is read again.
  const preset = request.range.preset;
  const range = search?.has("from") || preset === "custom" ? request.range : { preset, ...presetRange(preset, today) };
  const { from, to } = range;
  const basis = request.basis;
  // A new read keeps figures on screen: these dates' own, from now or from the last visit, else those of the dates
  // before, which say whose they are.
  const keptKey = `${from}|${to}|${basis}`;
  const [state, setState] = useState<ReportState>(() => {
    const report = kept.get(keptKey);
    return report ? { status: "ready", report, refreshing: true } : { status: "loading" };
  });
  const readKey = `${keptKey}|${nonce}`;
  const [shownReadKey, setShownReadKey] = useState(readKey);
  if (shownReadKey !== readKey) {
    setShownReadKey(readKey);
    setState((current) => {
      const now = current.status === "ready" ? current.report : undefined;
      const report = now?.from === from && now.to === to && now.basis === basis ? now : kept.get(keptKey) ?? now;
      return report ? { status: "ready", report, refreshing: true } : { status: "loading" };
    });
  }
  useEffect(() => {
    let live = true;
    convex.query(api.marketing.report.getReport, { from, to, basis }).then(
      (report) => {
        if (!live) return;
        kept.set(keptKey, report);
        setState({ status: "ready", report });
      },
      (error: unknown) => {
        if (!live) return;
        const message = errorText(error, "The report didn’t load.");
        // A failed re-read of the same dates keeps the figures already on screen.
        setState((current) =>
          current.status === "ready" && current.report.from === from && current.report.to === to && current.report.basis === basis
            ? { status: "ready", report: current.report, refreshError: message }
            : { status: "error", message },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [convex, from, to, basis, nonce, kept, keptKey]);

  // Sales that were being added at that moment are in a few seconds later: read once more, so the note goes by itself.
  const updating = state.status === "ready" && !state.refreshing && state.report.health.updating > 0;
  const readAgain = useRef<number | null>(null);
  useEffect(() => {
    if (!updating || readAgain.current === nonce) return;
    const timer = window.setTimeout(() => {
      readAgain.current = nonce + 1;
      setNonce(nonce + 1);
    }, READ_AGAIN_MS);
    return () => window.clearTimeout(timer);
  }, [updating, nonce]);

  // The previous period of the same length, for each figure's change: read in parallel with this
  // range's figures, and kept hidden until this range finishes without truncating. Kept on screen
  // while a refresh re-reads it; a failed read just shows no change. A range reaching today compares
  // through yesterday.
  const prior = comparisonWindow(from, to, today)?.previous ?? null;
  const priorScope = prior ? `${prior.from}|${prior.to}|${basis}` : null;
  const current = state.status === "ready" && state.report.from === from && state.report.to === to && state.report.basis === basis ? state : null;
  const priorReadKey = priorScope ? `${priorScope}|${nonce}` : null;
  const [previous, setPrevious] = useState<{ scope: string; report: ReportData | null } | null>(() => {
    const report = priorScope ? kept.get(priorScope) : undefined;
    return report ? { scope: priorScope!, report } : null;
  });
  useEffect(() => {
    if (!priorReadKey) return;
    const [priorFrom, priorTo, priorBasis] = priorReadKey.split("|");
    let live = true;
    convex.query(api.marketing.report.getReport, { from: priorFrom, to: priorTo, basis: priorBasis === "cash" ? "cash" : "cohort" }).then(
      (report) => {
        if (!live) return;
        kept.set(`${priorFrom}|${priorTo}|${priorBasis}`, report);
        setPrevious({ scope: `${priorFrom}|${priorTo}|${priorBasis}`, report });
      },
      () => live && setPrevious({ scope: `${priorFrom}|${priorTo}|${priorBasis}`, report: null }),
    );
    return () => {
      live = false;
    };
  }, [convex, priorReadKey, kept]);
  const previousReport = current && current.report.health.ready && !current.report.truncated && previous?.scope === priorScope ? previous.report ?? undefined : undefined;

  const sheetProperties = useMemo<AdminProperty[]>(
    () =>
      (properties ?? []).map((p) => ({
        _id: p._id,
        slug: p.slug,
        name: p.name,
        imageUrl: realPictures(p.images)[0],
        maxGuests: p.maxGuests,
        status: p.status,
        pricePerNight: p.pricePerNight,
        directDiscountPercent: p.directDiscountPercent,
        currency: p.currency,
      })),
    [properties],
  );

  return (
    <>
      <DashboardView
        request={{ ...request, range }}
        onRequestChange={setRequest}
        state={state}
        previous={previousReport}
        bookedThrough={({ from, to, property }) => <BookedThroughNights from={from} to={to} property={property as Id<"properties"> | null} />}
        givenAway={({ from, to, asOf }) => <GivenAway from={from} to={to} asOf={asOf} orderHref={receiptPath} onOpenStay={access.role === "admin" ? (id) => setStay(id as Id<"bookings">) : undefined} />}
        onRetry={() => setNonce((n) => n + 1)}
        today={today}
        campaignsHref={adminMarketingPath("campaigns")}
        linksHref={adminMarketingPath("links")}
        orderHref={receiptPath}
        onOpenStay={(id) => { if (access.role === "admin") setStay(id as Id<"bookings">); }}
        onSaveSpend={async ({ id, campaignId, amount, from: spendFrom, to: spendTo, note }) => {
          if (!access.capabilities.spend) throw new Error("Your Marketing role cannot manage spend.");
          await saveSpend({ id, campaignId, amount, from: spendFrom, to: spendTo, note });
          setNonce((n) => n + 1);
        }}
      />
      {/* Customers Phase 4b: count-only outreach audiences, below the report. */}
      <div className="mx-auto w-full min-w-0 max-w-7xl px-4 pb-4 sm:px-6"><AudiencesCard /></div>
      {/* Hotel bookings has no deep link, so a stay opens the same booking sheet here. */}
      {stay && access.role === "admin" ? <LazyBookingSheet bookingId={stay} properties={sheetProperties} onClose={() => setStay(null)} /> : null}
    </>
  );
}
