import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortMonth } from "convex/shared/commerce/stockMargins";
import { useRef, useState, type ReactNode } from "react";
import { useLocale } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { formatMonthSpan, staffDate, staffDateTime, staffTime } from "@/shared/format/dates";
import { countScopeText, type CountHeader } from "./count-display";
import { countError, type CountCopy } from "./count-errors";
import { approvesAsPartial, type CountReview, type CountReviewLine, type CountSaleRow } from "./count-review";
import { lineName, signed } from "./CountRoundParts";
import { createOperationKey, STOCK_PAGE_SIZE } from "./stock-format";
import { useOpeningGuard } from "./use-opening-guard";

const ANYONE = "anyone";
/** Changes listed in the confirm step before "+ N more". */
const CONFIRM_SHOWN = 5;

function SheetFooter({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">{children}</div>
  );
}

/** Ticked lines go back to be counted again, by anyone counting the round or one named counter. */
export function SendBackSheet({ t, branchId, branchName, header, review, lines, onClose }: {
  t: CountCopy; branchId: Id<"branches">; branchName: string; header: CountHeader; review: CountReview; lines: CountReviewLine[];
  onClose: (sent: boolean) => void;
}) {
  const sendBackForRecount = useMutation(api.commerce.stockCount.sendBackForRecount);
  const options = useQuery(api.commerce.stockCount.countStartOptions, { branchId });
  const [assignee, setAssignee] = useState<string>(ANYONE);
  const [busy, setBusy] = useState(false);
  // Both sheets here act on one tap: the second half of a double tap on the button that opened them isn't one.
  const justOpened = useOpeningGuard(true);
  const [failure, setFailure] = useState<string | null>(null);
  // Once sent, the review moves the focus to the recount; the sheet doesn't take it back to the button.
  const done = useRef(false);
  // A round with named counters sends back to one of them.
  const named = new Set<string>(header.counters);
  const people = (options?.counters ?? []).filter((row) => !named.size || named.has(row.staffGrantId));

  async function submit() {
    setBusy(true);
    setFailure(null);
    try {
      await sendBackForRecount({
        branchId, sessionId: review._id, lineIds: lines.map((line) => line._id), expectedRevision: review.revision,
        ...(assignee === ANYONE ? {} : { assignee: assignee as Id<"staffGrants"> }),
      });
      done.current = true;
      onClose(true);
    } catch (error) {
      setFailure(countError(t, error).text);
    } finally {
      setBusy(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={() => { if (!busy) onClose(false); }}
      onCloseAutoFocus={(event) => { if (done.current) event.preventDefault(); }}
      header={<><SheetTitle>{t("sendBack.title")}</SheetTitle><SheetDescription>{t("sendBack.description", { count: lines.length, branch: branchName })}</SheetDescription></>}
    >
      <div className="grid content-start gap-4 px-5 py-4 sm:px-6" data-testid="count-send-back">
        {failure ? <Callout tone="danger" role="alert">{failure}</Callout> : null}
        <ul className="grid gap-1 text-sm">
          {lines.map((line) => (
            <li key={line._id} className="flex justify-between gap-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">{lineName(t, line)}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{signed(line.diff ?? 0)}</span>
            </li>
          ))}
        </ul>
        <div className="grid gap-1.5">
          <label htmlFor="count-send-back-who" className="text-sm font-medium">{t("sendBack.who")}</label>
          <SelectField
            id="count-send-back-who"
            className="min-h-11"
            value={assignee}
            onValueChange={setAssignee}
            options={[{ value: ANYONE, label: t("sendBack.anyone") }, ...people.map((row) => ({ value: row.staffGrantId as string, label: row.label }))]}
          />
        </div>
        <p className="text-sm text-muted-foreground">{t("sendBack.hint")}</p>
      </div>
      <SheetFooter>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => onClose(false)}>{t("sendBack.keep")}</Button>
        <Button type="button" className="min-h-11" disabled={busy} onClick={() => { if (!justOpened()) void submit(); }}>
          {busy ? <Spinner label={t("sendBack.confirm")} className="text-current" /> : null}
          {t("sendBack.confirm")}
        </Button>
      </SheetFooter>
    </EditorSheet>
  );
}

/**
 * The confirm step: what changes, the self-approval and partial notes, then approve. One operation key per
 * payload, so a double tap or a retry after a lost answer approves once.
 */
export function ApproveSheet({ t, branchId, branchName, header, review, rows, onClose }: {
  t: CountCopy; branchId: Id<"branches">; branchName: string; header: CountHeader; review: CountReview; rows: CountReviewLine[];
  onClose: (approved: boolean) => void;
}) {
  const approveCount = useMutation(api.commerce.stockCount.approveCount);
  // One key per payload: a retry after a lost answer approves once; a changed round gets a new key.
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const justOpened = useOpeningGuard(true);
  const [failure, setFailure] = useState<string | null>(null);
  // Once approved, the review moves the focus to posting; the sheet doesn't take it back to the button.
  const done = useRef(false);
  const self = review.approval.status === "confirmSelfApproval";
  // The owner approves at once, but a round they counted in is still stored as self-approved.
  const ownerSelf = review.approval.status === "ready" && review.approval.selfApproval;
  const partial = approvesAsPartial(review);
  const { totals } = review;
  const shown = rows.slice(0, CONFIRM_SHOWN);
  // A count made in an earlier month can be dated the day it was counted, so it shows in that month's figures.
  const locale = useLocale();
  const [now] = useState(() => Date.now());
  const early = resortMonth(review.startedAt) < resortMonth(now);
  const dating = useQuery(api.commerce.stockCount.countDating, early ? { branchId, sessionId: review._id } : "skip");
  const [asCounted, setAsCounted] = useState(true);
  const canDate = !!dating && !dating.closed && (dating.more || dating.today < dating.checked);
  const month = (value: string) => formatMonthSpan(value, value, locale);

  async function submit() {
    setBusy(true);
    setFailure(null);
    const args = { expectedRevision: review.revision, ...(self ? { confirmSelfApproval: true } : {}), ...(partial ? { asPartial: true } : {}), ...(canDate && asCounted ? { dateAsCounted: true } : {}) };
    const payload = JSON.stringify(args);
    if (attempt.current?.payload !== payload) attempt.current = { payload, key: createOperationKey("count-approve") };
    try {
      await approveCount({ branchId, sessionId: review._id, operationKey: attempt.current.key, ...args });
      done.current = true;
      onClose(true);
    } catch (error) {
      const { code, text } = countError(t, error);
      setFailure(code === "COUNT_NEW_STOCK" ? t("review.newStockApprove") : text);
    } finally {
      setBusy(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={() => { if (!busy) onClose(false); }}
      onCloseAutoFocus={(event) => { if (done.current) event.preventDefault(); }}
      header={<><SheetTitle>{t("approve.title")}</SheetTitle><SheetDescription>{t("approve.description", { branch: branchName, kind: countScopeText(t, header) })}</SheetDescription></>}
    >
      <div className="grid content-start gap-4 px-5 py-4 sm:px-6" data-testid="count-approve">
        {failure ? <Callout tone="danger" role="alert">{failure}</Callout> : null}
        <p className="text-sm font-medium">{t("approve.summary", { count: totals.changed, n: totals.match })}</p>
        {shown.length ? (
          <ul className="grid gap-1 text-sm">
            {shown.map((line) => (
              <li key={line._id} className="flex justify-between gap-3">
                <span className="min-w-0 [overflow-wrap:anywhere]">{lineName(t, line)}</span>
                <span className="shrink-0 tabular-nums">{t("approve.change", { before: String(line.systemAtCount ?? 0), after: String(line.countedQty ?? 0) })}</span>
              </li>
            ))}
            {totals.changed > shown.length ? <li className="text-muted-foreground">{t("approve.more", { count: totals.changed - shown.length })}</li> : null}
          </ul>
        ) : null}
        {self ? <Callout tone="warning" role="status">{t("approve.selfApproved", { branch: branchName })}</Callout>
          : ownerSelf ? <Callout tone="warning" role="status">{t("review.ownerSelfApproval")}</Callout> : null}
        {partial ? <Callout tone="warning" role="status">{t("approve.partialNew", { count: totals.newStock })}</Callout>
          : review.partial && review.scope.kind === "branch" ? <Callout role="status">{t("approve.partial")}</Callout> : null}
        {canDate ? (
          <fieldset className="grid gap-1 text-sm">
            <legend className="mb-1 font-medium">{t("approve.dateTitle")}</legend>
            {[true, false].map((counted) => (
              <label key={String(counted)} className="flex min-h-11 items-center gap-3">
                <input type="radio" name="count-date" className="size-4 shrink-0" checked={asCounted === counted} onChange={() => setAsCounted(counted)} />
                <span className="min-w-0">{counted ? t("approve.dateCounted", { month: month(dating.month) }) : t("approve.dateToday", { month: month(resortMonth(now)), date: staffDate(now) })}</span>
              </label>
            ))}
            {asCounted && (dating.today || dating.more) ? (
              <p className="text-muted-foreground">{dating.more ? t("approve.dateAnyChanged") : t("approve.dateSomeToday", { count: dating.today })}</p>
            ) : null}
          </fieldset>
        ) : dating ? (
          <Callout role="status">
            {dating.closed ? t("approve.dateClosed", { month: month(dating.month), date: staffDate(now) }) : t("approve.dateAllToday", { date: staffDate(now) })}
          </Callout>
        ) : null}
        <p className="text-sm text-muted-foreground">{t("approve.posts")}</p>
      </div>
      <SheetFooter>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => onClose(false)}>{t("approve.back")}</Button>
        <Button type="button" className="min-h-11" disabled={busy || (early && dating === undefined)} onClick={() => { if (!justOpened()) void submit(); }}>
          {busy ? <Spinner label={t("approve.confirm")} className="text-current" /> : null}
          {partial ? t("approve.confirmPartial") : self ? t("approve.confirmSelf") : t("approve.confirm")}
        </Button>
      </SheetFooter>
    </EditorSheet>
  );
}

const TIMING = { beforeSale: "sales.beforeSale", afterSale: "sales.afterSale", mixed: "sales.mixed", notCounted: "sales.notCounted" } as const;

/** Sales and room bills of the round's items since it started, each before or after its line was counted. */
export function SalesSheet({ t, branchId, branchName, review, onClose }: {
  t: CountCopy; branchId: Id<"branches">; branchName: string; review: CountReview; onClose: () => void;
}) {
  const sales = usePaginatedQuery(api.commerce.stockCount.countSalesWindow, { branchId, sessionId: review._id }, { initialNumItems: STOCK_PAGE_SIZE });
  const rows: CountSaleRow[] = sales.results;
  return (
    <EditorSheet
      open wide onClose={onClose}
      header={<><SheetTitle>{t("sales.title")}</SheetTitle><SheetDescription>{t("sales.description", { branch: branchName, time: staffDateTime(review.startedAt) })}</SheetDescription></>}
    >
      <div className="grid content-start gap-3 px-5 py-4 sm:px-6" data-testid="count-sales">
        <p className="text-sm text-muted-foreground">{t("sales.how")}</p>
        {sales.status === "LoadingFirstPage" ? <SkeletonRows label={t("sales.loading")} rows={3} /> : rows.length === 0 ? (
          sales.status === "Exhausted" ? <p className="py-6 text-center text-sm text-muted-foreground">{t("sales.empty")}</p> : null
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {rows.map((row) => (
              <li key={row._id} className="grid gap-0.5 px-3 py-2.5 text-sm">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{row.itemLabel ?? t("sales.item")}</span>
                  <span className="shrink-0 tabular-nums">{signed(row.delta)}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {staffTime(row.createdAt)} · {row.kind === "room_bill" ? t("sales.roomBill") : t("sales.sale")} · {t(TIMING[row.counted])}
                </span>
              </li>
            ))}
          </ul>
        )}
        {sales.status === "CanLoadMore" || sales.status === "LoadingMore" ? (
          <Button type="button" variant="outline" className="min-h-11 justify-self-start" disabled={sales.status === "LoadingMore"} onClick={() => sales.loadMore(STOCK_PAGE_SIZE)}>
            {t("sales.loadMore")}
          </Button>
        ) : null}
      </div>
      <SheetFooter>
        <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>{t("sales.back")}</Button>
      </SheetFooter>
    </EditorSheet>
  );
}
