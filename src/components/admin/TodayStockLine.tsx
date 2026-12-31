import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import {
  countsToReviewHref, deliveriesDueHref, expiredLotsHref, heldDeliveriesHref, jobCount, lowStockHref,
  receiveOrderHref, recountHref, requestsToApproveHref, requestsToOrderHref, transfersArrivingHref,
} from "@/components/stock/job-links";
import type { AppHref } from "@/platform/href";
import { useStoredState } from "@/lib/use-stored-state";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { useStaffAccess } from "./staff-access";
import { useStockBranch } from "./use-stock-branch";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";
import { useQueryStatus } from "@/shared/convex/use-query-status";

type Summary = FunctionReturnType<typeof api.commerce.stockToday.summary>;
type Low = FunctionReturnType<typeof api.commerce.stockToday.lowStock>;
export type Job = { key: string; href: AppHref; message: string; values?: ReturnType<typeof jobCount> };

/** The line is one row of one height, loading or not, so Today below it moves only when the person opens the rest. */
const ROW = "h-11";
const JOB_TEXT = "text-sm font-semibold";
const LINK = `inline-flex min-h-11 items-center rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${JOB_TEXT}`;
/** "+N more": as wide as its words, and at least a finger wide. */
const MORE = `${LINK} min-w-11 shrink-0 justify-center whitespace-nowrap tabular-nums`;

/**
 * The jobs, most urgent first, each opening where it is done: the ones that don't fit the row are the ones that can
 * best wait. Goods at the door and expired lots lead, then what keeps someone else waiting, then buying and counting.
 * Deliveries someone else has to receive come last: there is nothing for this person to do with them.
 */
export function jobsOf(summary: Summary, low: Low | undefined): Job[] {
  const jobs: Job[] = [];
  const add = (key: string, job: { count: number; more: boolean } | undefined, href: () => AppHref, message = key) => {
    if (job) jobs.push({ key, href: href(), message, values: jobCount(job) });
  };
  const { deliveriesDue: due, transfersArriving: arriving, countsToReview: review } = summary;
  // One order this person can receive opens its receive sheet; several, or someone else's job, open the list.
  const deliveries = () => add("deliveriesDue", due, () => (due?.orderId ? receiveOrderHref(due.orderId) : deliveriesDueHref()), due?.theirs ? "deliveriesDueTheirs" : "deliveriesDue");
  if (!due?.theirs) deliveries();
  add("expiredLots", summary.expiredLots, expiredLotsHref);
  add("transfersArriving", arriving, () => transfersArrivingHref(arriving?.transferId));
  add("requestsToApprove", summary.requestsToApprove, requestsToApproveHref);
  add("countsToReview", review, () => countsToReviewHref(review?.sessionId));
  add("heldDeliveries", summary.heldDeliveries, heldDeliveriesHref);
  add("requestsToOrder", summary.requestsToOrder, requestsToOrderHref);
  if (low) {
    if ("unknown" in low) jobs.push({ key: "lowStock", href: lowStockHref(), message: "lowStockUnknown" });
    else add("lowStock", low, lowStockHref);
  }
  add("recount", summary.recount, recountHref);
  if (due?.theirs) deliveries();
  return jobs;
}

/**
 * Today's Stock line at the working branch: the jobs waiting that this person's stock roles let them act on. Nothing
 * for people without a stock role, when nothing waits, or when the read fails.
 */
export function TodayStockLine({ today }: { today: string }) {
  const { branch, email } = useStockBranch();
  const access = useStaffAccess();
  if (!branch) return null;
  const holdsRole = access.stockBranchIds?.includes(branch.id) === true;
  // An owner needs no stock role to have a count to review.
  return <StockJobs key={branch.id} branchId={branch.id} today={today} storageKey={`today-stock-line:${email}:${branch.id}`}
    holdsRole={holdsRole} mayShow={holdsRole || access.role === "owner"} />;
}

function StockJobs({ branchId, today, storageKey, holdsRole, mayShow }: {
  branchId: Id<"branches">; today: string; storageKey: string; holdsRole: boolean; mayShow: boolean;
}) {
  const result = useKeptQueryStatus(api.commerce.stockToday.summary, { branchId, today });
  // Read on its own, and not kept: every sale changes it. Without a role here the answer is always nothing, so it isn't asked.
  const low = useQueryStatus(api.commerce.stockToday.lowStock, holdsRole ? { branchId } : "skip");
  const lowPending = holdsRole && low.status === "pending";
  // Both first: a job arriving late could push a link into "+N more" from under a finger.
  const loading = result.status === "pending" || lowPending;
  const jobs = result.data ? jobsOf(result.data, low.data) : [];
  const shows = jobs.length > 0;
  const answered = result.status === "success" && !lowPending;
  // Whether the line showed last time on this device, so loading holds its row only then. Before that, the role says.
  const [shownLast, rememberShown] = useStoredState(storageKey, holdsRole ? "1" : "0");
  useEffect(() => {
    if (answered) rememberShown(shows ? "1" : "0");
  }, [answered, shows, rememberShown]);
  if (loading) {
    return mayShow && shownLast === "1" ? <div aria-hidden="true" className={ROW} /> : null;
  }
  return shows ? <JobList jobs={jobs} /> : null;
}

/** How many of the first items fit the row whole, leaving room for the button when some don't. At least one. */
function fitting(row: number, widths: number[], gap: number, button: number) {
  const used = (count: number) => widths.slice(0, count).reduce((sum, width) => sum + width, gap * (count - 1));
  if (used(widths.length) <= row) return widths.length;
  let count = widths.length - 1;
  while (count > 1 && used(count) + gap + button > row) count -= 1;
  return Math.max(1, count);
}

/**
 * Measures a hidden ruler (the items, then the button) against the row, before the first paint and again when either
 * changes size: a turned phone, a longer language, a late font.
 */
function useFitting(items: number) {
  const row = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  useLayoutEffect(() => {
    const box = row.current;
    const measured = ruler.current;
    if (!box || !measured) return;
    const measure = () => {
      const widths = Array.from(measured.children, (child) => child.getBoundingClientRect().width);
      const button = widths.pop() ?? 0;
      setFit(fitting(box.getBoundingClientRect().width, widths, parseFloat(getComputedStyle(measured).columnGap) || 0, button));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(measured);
    return () => observer.disconnect();
  }, [items]);
  return { row, ruler, fit };
}

const Dot = () => <span aria-hidden="true" className="text-muted-foreground">·</span>;

/**
 * The jobs that fit one row whole, then "+N more", which opens the rest underneath. Jobs that aren't shown aren't
 * in the page, so nothing hidden can be reached.
 */
function JobList({ jobs }: { jobs: Job[] }) {
  const t = useTranslations("Commerce.stock.today");
  const { row, ruler, fit } = useFitting(jobs.length);
  const [open, setOpen] = useState(false);
  const rest = useRef<HTMLUListElement>(null);
  // The button goes away as it opens: the focus moves to the first job it showed.
  useEffect(() => {
    if (open) rest.current?.querySelector("a")?.focus();
  }, [open]);
  const hidden = jobs.slice(fit);
  return (
    <nav aria-label={t("label")} className="relative min-w-0">
      <div ref={row} className={cn(ROW, "flex items-center gap-x-2")}>
        <ul className="flex min-w-0 items-center gap-x-2">
          {jobs.slice(0, fit).map((job, index) => (
            // The first may wrap inside the row, for a job too long for a narrow phone.
            <li key={job.key} className={cn("flex items-center gap-x-2", index === 0 ? "min-w-0" : "shrink-0 whitespace-nowrap")}>
              {index > 0 ? <Dot /> : null}
              <Link href={job.href} className={LINK}>{t(job.message, job.values)}</Link>
            </li>
          ))}
        </ul>
        {hidden.length && !open ? (
          <button type="button" className={MORE} aria-expanded={false} aria-label={t("moreLabel", { count: hidden.length })} onClick={() => setOpen(true)}>
            {t("more", { count: hidden.length })}
          </button>
        ) : null}
      </div>
      {hidden.length && open ? (
        <ul ref={rest} className="flex flex-wrap gap-x-4">
          {hidden.map((job) => (
            <li key={job.key} className="flex min-w-0">
              <Link href={job.href} className={LINK}>{t(job.message, job.values)}</Link>
            </li>
          ))}
        </ul>
      ) : null}
      {/* The ruler: the same words at the same size, as text only, never seen, read or focused. */}
      <div aria-hidden="true" className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
        <div ref={ruler} className="flex w-max gap-x-2 whitespace-nowrap">
          {jobs.map((job, index) => (
            <span key={job.key} className="flex gap-x-2">
              {index > 0 ? <Dot /> : null}
              <span className={JOB_TEXT}>{t(job.message, job.values)}</span>
            </span>
          ))}
          <span className={MORE}>{t("more", { count: jobs.length })}</span>
        </div>
      </div>
    </nav>
  );
}

/** One Stock job in this person's words. */
export function StockJobText({ job }: { job: Job }) {
  return useTranslations("Commerce.stock.today")(job.message, job.values);
}
