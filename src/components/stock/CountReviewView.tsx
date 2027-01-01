import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { COUNT_NOTE_MAX, type CountReason } from "convex/shared/commerce/stockCount";
import { ArrowDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { MoreMenu } from "@/components/ui/more-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffDateTime, staffTime } from "@/shared/format/dates";
import { PHONE_LIST } from "./phone-list";
import { BulkReasonCard, BulkReasonResult, BulkReasonSheet, ReasonChip, useBulkReasons } from "./CountBulkReasons";
import type { CountHeader } from "./count-display";
import { countError, type CountCopy } from "./count-errors";
import { approveBlock, nettingItems, reasonsFor, type CountReview, type CountReviewLine } from "./count-review";
import { lineName, reasonText, RoundHeading, roundSubtitle, signed } from "./CountRoundParts";
import { ApproveSheet, SalesSheet, SendBackSheet } from "./CountReviewSheets";
import { CancelCountSheet } from "./CountSheetParts";
import { STOCK_PAGE_SIZE } from "./stock-format";
import { STOCK_TABLE } from "./stock-table";
import { useLoadAhead } from "./use-load-ahead";
import { useNextMissingReason } from "./use-next-missing-reason";

type LineId = Id<"stockCountLines">;
type Sheet = "sendBack" | "reasons" | "approve" | "sales" | "cancel" | null;
const NONE: ReadonlySet<LineId> = new Set();

/**
 * Stock › Counts › one round, for a lead or the owner once it is sent: the units summary, the changed lines with
 * their system numbers, reasons (one for many lines, or line by line), ticks to give lines a reason or send them
 * back, the approver's state and the confirm step; then posting progress (Retry when it stopped). Counters never
 * reach this page: system numbers come only from countReview.
 */
export function CountReviewView({ t, branchId, branchName, header, onCount }: {
  t: CountCopy; branchId: Id<"branches">; branchName: string; header: CountHeader;
  /** Opens the count sheet: the lines sent back in a recount, or new stock still to count. */
  onCount: () => void;
}) {
  const sessionId = header._id;
  const review = useQueryStatus(api.commerce.stockCount.countReview, { branchId, sessionId });
  const lines = usePaginatedQuery(api.commerce.stockCount.countReviewLines, { branchId, sessionId }, { initialNumItems: STOCK_PAGE_SIZE });
  // Ticks belong to one review: a recount (or its return) starts with none.
  const [picked, setPicked] = useState<{ phase: string; ids: ReadonlySet<LineId> }>({ phase: "", ids: NONE });
  // The below-0 count the lead already acted on (sent back or kept); a higher count warns again.
  const [belowZeroSeen, setBelowZeroSeen] = useState(0);
  const [sheet, setSheet] = useState<Sheet>(null);
  // After a send-back or approval, focus moves to the recount or posting status that follows.
  const [acted, setActed] = useState(false);
  const phase = `${review.data?.state}:${header.recountRound}`;
  // The count's own order: a line stays where it is when it gets a reason.
  const rows = lines.results;
  const allLoaded = lines.status === "Exhausted";
  const ticked = review.data?.permissions.canSendBack && picked.phase === phase ? picked.ids : NONE;
  const tickedRows = rows.filter((line) => ticked.has(line._id));
  const tick = (lineIds: LineId[], on: boolean) => setPicked((current) => {
    const next = new Set(current.phase === phase ? current.ids : NONE);
    for (const lineId of lineIds) {
      if (on) next.add(lineId);
      else next.delete(lineId);
    }
    return { phase, ids: next };
  });
  const totals = { short: review.data?.totals.short.lines ?? 0, over: review.data?.totals.over.lines ?? 0 };
  const bulk = useBulkReasons({ branchId, sessionId, rows, totals, complete: allLoaded, selected: tickedRows, onSaved: (lineIds) => tick(lineIds, false) });
  const bulkResult = useRef<HTMLParagraphElement>(null);
  const reasonButton = useRef<HTMLButtonElement>(null);
  const loadMore = () => lines.loadMore(STOCK_PAGE_SIZE);
  const missingJump = useNextMissingReason({
    lines: rows, complete: allLoaded, canLoad: lines.status === "CanLoadMore", load: loadMore,
  });
  const strip = useLoadAhead({ ready: lines.status === "CanLoadMore", loaded: rows.length, rows: rows.length, load: loadMore });

  const heading = (
    <RoundHeading
      t={t}
      title={t("review.title", { branch: branchName })}
      subtitle={roundSubtitle(t, header)}
      state={header.state}
      tags={header.selfApproved ? [t("review.selfApproved")] : []}
      menu={<MoreMenu className="size-11" label={t("sheet.more")} items={[{ label: t("cancel.open"), onSelect: () => setSheet("cancel"), destructive: true, hidden: !header.permissions.canCancel }]} />}
    />
  );
  const cancel = sheet === "cancel" ? <CancelCountSheet t={t} branchId={branchId} sessionId={sessionId} onClose={() => setSheet(null)} /> : null;
  if (review.status === "pending") return <div className="grid gap-5">{heading}<SkeletonRows label={t("review.loading")} rows={4} /></div>;
  if (review.status === "error") return <div className="grid gap-5">{heading}<Callout tone="danger" role="alert">{countError(t, review.error).text}</Callout>{cancel}</div>;

  const data = review.data;
  const open = data.state === "review";
  const block = approveBlock(data, tickedRows.length);
  const netting = nettingItems(rows, allLoaded);
  const belowZero = data.totals.belowZero;
  const negative = open && belowZero.lines > belowZeroSeen ? rows.filter((line) => line.negativeAfterPosting) : [];

  return (
    <div className="grid gap-5" data-testid="count-review">
      {heading}
      {data.state === "posting" ? <PostingPanel t={t} branchId={branchId} review={data} focus={acted} onFocused={() => setActed(false)} /> : null}
      {data.state === "recount" ? <RecountPanel t={t} branchId={branchId} review={data} onCount={onCount} focus={acted} onFocused={() => setActed(false)} /> : null}

      <SummaryTiles t={t} review={data} />

      {open ? <ReviewNotices t={t} review={data} branchName={branchName} onCount={header.permissions.canCount ? onCount : undefined} /> : null}
      {open && belowZero.lines > belowZeroSeen ? (
        <NegativeCard
          t={t} total={belowZero} lines={negative}
          onSendBack={data.permissions.canSendBack && negative.length ? () => { tick(negative.map((line) => line._id), true); setBelowZeroSeen(belowZero.lines); } : undefined}
          onKeep={() => setBelowZeroSeen(belowZero.lines)}
        />
      ) : null}

      <section aria-labelledby="count-review-lines" className="grid gap-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h3 id="count-review-lines" className="text-sm font-semibold">{t("review.table")}</h3>
          <Button type="button" variant="ghost" className="h-auto min-h-11 max-w-full whitespace-normal text-start" onClick={() => setSheet("sales")}>{t("review.salesLink")}</Button>
        </div>
        {/* A round with one changed line has its reasons in the row. */}
        {data.permissions.canSetReasons && data.totals.missingReasons > 0 && (rows.length > 1 || !allLoaded) && bulk.groups.length ? (
          <BulkReasonCard t={t} bulk={bulk} selected={tickedRows.length} missing={data.totals.missingReasons} />
        ) : null}
        {data.permissions.canSetReasons ? <BulkReasonResult t={t} bulk={bulk} focusRef={bulkResult} /> : null}
        <Card className={cn("overflow-hidden", PHONE_LIST)}>
          {rows.length === 0 && !allLoaded ? <SkeletonRows label={t("review.loading")} rows={4} /> : rows.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t("review.noChanges")}</p>
          ) : (
            <ReviewTable
              t={t} branchId={branchId} sessionId={sessionId} review={data} rows={rows} ticked={ticked} netting={netting}
              onTick={(lineId, on) => tick([lineId], on)}
            />
          )}
        </Card>
        {lines.status === "CanLoadMore" || lines.status === "LoadingMore" ? (
          <div ref={strip} className="flex justify-center">
            <Button type="button" variant="ghost" className="min-h-11" disabled={lines.status === "LoadingMore"} onClick={loadMore}>{t("review.loadMore")}</Button>
          </div>
        ) : null}
      </section>

      {data.state === "review" || data.state === "recount" ? (
        <div className="sticky bottom-[var(--admin-tab-bar,0px)] z-20 border-t border-border bg-background/95 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/80" data-testid="count-review-bar">
          <div className="flex w-full flex-wrap items-center justify-end gap-x-3 gap-y-2">
            <BlockText t={t} block={block} onJump={data.permissions.canSetReasons ? missingJump : undefined} />
            {data.permissions.canSendBack && tickedRows.length ? (
              <>
                {data.permissions.canSetReasons ? (
                  <Button ref={reasonButton} type="button" className="min-h-11" onClick={() => setSheet("reasons")}>{t("review.bulkOpen")}</Button>
                ) : null}
                <Button type="button" variant="ghost" className="min-h-11" onClick={() => setSheet("sendBack")}>
                  {t("review.sendBack", { count: tickedRows.length })}
                </Button>
              </>
            ) : null}
            {/* Waits while lines are selected; on a phone it leaves the room to what can be done with them. */}
            <Button type="button" className={cn("h-auto min-h-11 max-w-full whitespace-normal", tickedRows.length > 0 && "max-sm:hidden")} disabled={block !== null} onClick={() => setSheet("approve")}>
              {data.approval.status === "confirmSelfApproval" ? t("review.approveSelf") : t("review.approve")}
            </Button>
          </div>
        </div>
      ) : null}

      {sheet === "sendBack" ? (
        <SendBackSheet
          t={t} branchId={branchId} branchName={branchName} header={header} review={data} lines={tickedRows}
          onClose={(sent) => { setSheet(null); if (sent) { setPicked({ phase, ids: NONE }); setActed(true); } }}
        />
      ) : null}
      {sheet === "reasons" && tickedRows.length ? (
        <BulkReasonSheet
          t={t} bulk={bulk} onClose={() => setSheet(null)}
          onCloseAutoFocus={(event) => { if (!reasonButton.current) { event.preventDefault(); bulkResult.current?.focus({ preventScroll: true }); } }}
        />
      ) : null}
      {sheet === "approve" ? (
        <ApproveSheet
          t={t} branchId={branchId} branchName={branchName} header={header} review={data} rows={rows}
          onClose={(approved) => { setSheet(null); if (approved) setActed(true); }}
        />
      ) : null}
      {sheet === "sales" ? <SalesSheet t={t} branchId={branchId} branchName={branchName} review={data} onClose={() => setSheet(null)} /> : null}
      {cancel}
    </div>
  );
}

/** Match / Short / Over in lines, with units under Short and Over. */
function SummaryTiles({ t, review }: { t: CountCopy; review: CountReview }) {
  const { totals } = review;
  const tiles = [
    { key: "match", label: t("review.match"), value: totals.match, hint: t("review.matchHint") },
    { key: "short", label: t("review.short"), value: totals.short.lines, hint: t("review.unitsShort", { count: totals.short.units }) },
    { key: "over", label: t("review.over"), value: totals.over.lines, hint: t("review.unitsOver", { count: totals.over.units }) },
  ];
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(5.5rem,100%),1fr))] gap-2 sm:gap-3" data-testid="count-review-tiles" aria-label={t("review.tilesLabel")} role="group">
      {tiles.map((tile) => (
        <div key={tile.key} className="grid min-w-0 content-start gap-1">
          <span className="text-xs text-muted-foreground">{tile.label}</span>
          <span className="text-2xl font-semibold tabular-nums leading-tight">{tile.value}</span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{tile.hint}</span>
        </div>
      ))}
    </div>
  );
}

/** What stands in the way of approving, and the approver's own state. */
function ReviewNotices({ t, review, branchName, onCount }: { t: CountCopy; review: CountReview; branchName: string; onCount?: () => void }) {
  const { totals, approval } = review;
  const counted = approval.counted;
  return (
    <>
      {totals.overRule > 0 ? <Callout role="status">{t("review.overRuleNote", { count: totals.overRule, units: review.recountUnits })}</Callout> : null}
      {totals.newStock > 0 ? (
        <Callout
          tone="warning" role="status"
          action={onCount ? <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={onCount}>{t("send.countThem")}</Button> : undefined}
        >
          {t("review.newStock", { count: totals.newStock })}
        </Callout>
      ) : null}
      {totals.tooManyFoundLots ? <Callout tone="danger" role="alert">{t("review.tooManyFoundLots")}</Callout> : null}
      {totals.lotCodeTaken > 0 ? <Callout tone="danger" role="alert">{t("review.lotCodeTaken", { count: totals.lotCodeTaken })}</Callout> : null}
      {approval.status === "anotherLead" ? (
        <Callout tone="warning" role="status">
          {counted.atLeast ? t("review.anotherLeadMany") : t("review.anotherLead", { count: counted.lines })}
        </Callout>
      ) : approval.status === "ownerOnly" ? (
        <Callout tone="warning" role="status">{t("review.ownerOnly")}</Callout>
      ) : approval.status === "confirmSelfApproval" ? (
        <Callout tone="warning" role="status">{t("review.selfApproval", { branch: branchName })}</Callout>
      ) : approval.status === "ready" && approval.selfApproval ? (
        <Callout tone="warning" role="status">{t("review.ownerSelfApproval")}</Callout>
      ) : null}
    </>
  );
}

function BlockText({ t, block, onJump }: { t: CountCopy; block: ReturnType<typeof approveBlock>; /** To the next line without a reason. */ onJump?: () => void }) {
  if (!block) return null;
  if (block.kind === "reasons" && onJump) {
    return (
      <Button type="button" variant="ghost" className="min-h-11" onClick={onJump}>
        {t("review.jumpMissing", { count: block.count })}
        <ArrowDown aria-hidden className="size-4" />
      </Button>
    );
  }
  const text = block.kind === "ticked" ? t("review.untickFirst")
    : block.kind === "reasons" ? t("review.reasonsMissing", { count: block.count })
    : block.kind === "closed" ? t("review.waitingRecount")
    : null;
  return text ? <span className="text-sm text-muted-foreground" role="status">{text}</span> : null;
}

/**
 * Lines that would leave stock below 0, counted by the server across the round (`total`) with the loaded ones listed.
 * Posting is never blocked: the lead sends the loaded ones back, or keeps the count.
 */
function NegativeCard({ t, total, lines, onSendBack, onKeep }: {
  t: CountCopy; total: { lines: number; atLeast: boolean }; lines: CountReviewLine[]; onSendBack?: () => void; onKeep: () => void;
}) {
  return (
    <div role="group" aria-label={t("review.negativeLabel")} className="grid gap-3 rounded-lg bg-amber-50 p-3 text-sm dark:bg-amber-950/40" data-testid="count-negative">
      <p className="font-semibold">{total.atLeast ? t("review.negativeCountMany", { count: total.lines }) : t("review.negativeCount", { count: total.lines })}</p>
      {lines.length ? (
        <ul className="grid gap-2">
          {lines.map((line) => (
            <li key={line._id} className="grid gap-0.5">
              <span className="font-medium [overflow-wrap:anywhere]">{t("review.negativeTitle", { name: lineName(t, line), count: line.afterPosting ?? 0 })}</span>
              <span className="text-muted-foreground">
                {t("review.negativeBody", { quantity: line.countedQty ?? 0, time: line.countedAt ? staffTime(line.countedAt) : "", current: line.onHandNow ?? 0 })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {total.atLeast || total.lines > lines.length ? <p className="text-xs text-muted-foreground">{t("review.negativeMore")}</p> : null}
      <p className="text-xs text-muted-foreground">{t("review.negativeHint")}</p>
      <div className="flex flex-wrap gap-2">
        {onSendBack ? <Button type="button" className="min-h-11" onClick={onSendBack}>{t("review.negativeSendBack")}</Button> : null}
        <Button type="button" variant="ghost" className="min-h-11" onClick={onKeep}>{t("review.negativeKeep")}</Button>
      </div>
    </div>
  );
}

function ReviewTable({ t, branchId, sessionId, review, rows, ticked, netting, onTick }: {
  t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; review: CountReview; rows: CountReviewLine[];
  ticked: ReadonlySet<LineId>; netting: ReadonlySet<string>; onTick: (lineId: LineId, on: boolean) => void;
}) {
  const canTick = review.permissions.canSendBack;
  return (
    <table className={STOCK_TABLE.table}>
      <thead className={STOCK_TABLE.head}>
        <tr>
          {canTick ? <th scope="col" className={cn(STOCK_TABLE.th, "w-12")}><span className="sr-only">{t("review.colSelect")}</span></th> : null}
          <th scope="col" className={STOCK_TABLE.th}>{t("review.colItem")}</th>
          <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>{t("review.colSystem")}</th>
          <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>{t("review.colCounted")}</th>
          <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>{t("review.colDiff")}</th>
          <th scope="col" className={STOCK_TABLE.th}>{t("review.colBy")}</th>
          <th scope="col" className={STOCK_TABLE.th}>{t("review.colReason")}</th>
        </tr>
      </thead>
      <tbody className={STOCK_TABLE.body}>
        {rows.map((line) => {
          const name = lineName(t, line);
          const diff = line.diff ?? 0;
          return (
            <tr key={line._id} className={cn(STOCK_TABLE.row, canTick && "lg:[&>td:first-child]:w-12")} data-line-label={line.label} data-line-id={line._id} tabIndex={-1}>
              {canTick ? (
                <td className={cn(STOCK_TABLE.cell, "max-lg:col-span-full")}>
                  <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-5 accent-primary"
                      checked={ticked.has(line._id)}
                      aria-label={t("review.select", { name })}
                      onChange={(event) => onTick(line._id, event.target.checked)}
                    />
                    <span className="lg:sr-only">{t("review.colSelect")}</span>
                  </label>
                </td>
              ) : null}
              <td data-label={t("review.colItem")} className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled)}>
                <span className="block font-medium [overflow-wrap:anywhere]">{line.label}</span>
                <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  {line.lotCode ? (
                    <span>{line.unidentified ? t("lots.unidentified") : line.lotId ? t("review.lot", { code: line.lotCode }) : t("review.foundLot", { code: line.lotCode })}</span>
                  ) : null}
                  {line.sku ? <span className="[overflow-wrap:anywhere]">{line.sku}</span> : null}
                  {line.overRule ? <StatusBadge tone="warning" label={t("review.overRuleTag")} /> : null}
                  {line.firstCount ? <StatusBadge tone="info" label={t("review.recounted")} /> : null}
                  {line.addedAfterStart ? <StatusBadge tone="muted" label={t("review.newStockTag")} /> : null}
                  {netting.has(line.variantId) ? <StatusBadge tone="success" label={t("review.totalMatches")} /> : null}
                  {line.blocking === "lot_code_taken" ? <StatusBadge tone="danger" label={t("review.codeTaken")} /> : null}
                  {line.negativeAfterPosting ? <StatusBadge tone="danger" label={t("review.afterPosting", { count: line.afterPosting ?? 0 })} /> : null}
                </span>
              </td>
              <td data-label={t("review.colSystem")} className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "tabular-nums lg:text-right")}>{line.systemAtCount ?? "–"}</td>
              <td data-label={t("review.colCounted")} className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "tabular-nums lg:text-right")}>
                {line.countedQty ?? "–"}
                {line.firstCount ? (
                  <span className="block text-xs text-muted-foreground">{t("review.firstCount", { count: line.firstCount.qty, name: line.firstCount.by })}</span>
                ) : null}
              </td>
              <td data-label={t("review.colDiff")} className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-medium tabular-nums lg:text-right", diff < 0 ? "text-destructive" : "text-amber-700 dark:text-amber-300")}>
                {signed(diff)}
              </td>
              <td data-label={t("review.colBy")} className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "text-sm [overflow-wrap:anywhere]")}>
                {line.countedByLabel ?? "–"}
                {line.countedAt ? <span className="block text-xs text-muted-foreground">{staffDateTime(line.countedAt)}</span> : null}
              </td>
              <td data-label={t("review.colReason")} className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "max-lg:col-span-full")}>
                {review.permissions.canSetReasons ? (
                  <ReasonPicker t={t} branchId={branchId} sessionId={sessionId} line={line} name={name} />
                ) : (
                  <span className="text-sm">{line.reasonCode ? reasonText(t, line.reasonCode, line.note) : t("review.noReason")}</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The reasons that fit the line's direction, one tap each; Other saves with its note. */
function ReasonPicker({ t, branchId, sessionId, line, name }: {
  t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; line: CountReviewLine; name: string;
}) {
  const setCountReasons = useMutation(api.commerce.stockCount.setCountReasons);
  const [choosingOther, setChoosingOther] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const showOther = choosingOther || line.reasonCode === "other";
  const noteText = note ?? line.note ?? "";

  async function save(reasonCode: CountReason, withNote?: string) {
    setBusy(true);
    setFailure(null);
    try {
      await setCountReasons({
        branchId, sessionId,
        entries: [{ lineId: line._id, reasonCode, ...(withNote ? { note: withNote } : {}), expectedRevision: line.revision }],
      });
      setNote(null);
      if (reasonCode !== "other") setChoosingOther(false);
    } catch (error) {
      setFailure(countError(t, error).text);
    } finally {
      setBusy(false);
    }
  }

  function pick(reason: CountReason) {
    if (reason === "other") {
      setChoosingOther(true);
      return;
    }
    if (reason !== line.reasonCode || line.note) void save(reason);
    else setChoosingOther(false);
  }

  const noteId = `count-note-${line._id}`;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("review.reasonFor", { name })}>
        {reasonsFor(line.diff).map((reason) => {
          const pressed = reason === "other" ? showOther : line.reasonCode === reason && !choosingOther;
          return (
            <ReasonChip key={reason} t={t} reason={reason} aria-pressed={pressed} disabled={busy} onClick={() => pick(reason)} />
          );
        })}
      </div>
      {showOther ? (
        <form
          data-enter-submits
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => { event.preventDefault(); if (noteText.trim()) void save("other", noteText.trim()); else setFailure(t("errors.noteRequired")); }}
        >
          <Input
            id={noteId}
            value={noteText}
            maxLength={COUNT_NOTE_MAX}
            aria-label={t("review.noteLabel", { name })}
            placeholder={t("review.notePlaceholder")}
            onChange={(event) => { setNote(event.target.value); setFailure(null); }}
            className="min-h-11 min-w-0 flex-1 basis-40 text-sm lg:min-h-9"
          />
          <Button type="submit" size="sm" variant="ghost" className="min-h-11 lg:min-h-9" disabled={busy || (noteText.trim() === (line.note ?? "") && line.reasonCode === "other")}>
            {t("review.saveNote")}
          </Button>
        </form>
      ) : null}
      {busy ? <span className="text-xs text-muted-foreground" role="status">{t("save.saving")}</span> : null}
      {failure ? <p role="alert" className="text-xs text-destructive">{failure}</p> : null}
    </div>
  );
}

type Focus = { focus: boolean; onFocused: () => void };

/** Takes the focus once after the lead's own send-back or approval, so what follows is read next. */
function useFocusOn({ focus, onFocused }: Focus) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    ref.current?.focus();
    onFocused();
  }, [focus, onFocused]);
  return ref;
}

/** The lines still waiting in the recount (counted by the server), and who has each. */
function RecountPanel({ t, branchId, review, onCount, ...focus }: { t: CountCopy; branchId: Id<"branches">; review: CountReview; onCount: () => void } & Focus) {
  const lines = usePaginatedQuery(api.commerce.stockCount.countLines, { branchId, sessionId: review._id, status: "recount" }, { initialNumItems: STOCK_PAGE_SIZE });
  const options = useQuery(api.commerce.stockCount.countStartOptions, { branchId });
  const names = new Map((options?.counters ?? []).map((row) => [row.staffGrantId as string, row.label]));
  const waiting = lines.results;
  const total = review.totals.recountLines.lines;
  const ref = useFocusOn(focus);
  return (
    <div ref={ref} tabIndex={-1} aria-labelledby="count-recount-title" className="grid gap-3 outline-none" data-testid="count-recount">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h3 id="count-recount-title" className="text-sm font-semibold">{t("review.recountTitle", { count: total })}</h3>
          <p className="text-sm text-muted-foreground">{total ? t("review.recountBody") : t("review.recountAllCounted")}</p>
        </div>
        {total ? <Button type="button" variant="secondary" className="min-h-11" onClick={onCount}>{t("review.recountCount")}</Button> : null}
      </div>
      {waiting.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {waiting.map((line) => (
            <li key={line._id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{lineName(t, line)}</span>
              <span className="text-muted-foreground">
                {line.recountAssignee ? t("review.recountWith", { name: names.get(line.recountAssignee) ?? t("review.recountSomeone") }) : t("review.recountAnyone")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {lines.status === "CanLoadMore" ? (
        <Button type="button" variant="ghost" className="min-h-11 justify-self-start" onClick={() => lines.loadMore(STOCK_PAGE_SIZE)}>{t("review.loadMore")}</Button>
      ) : null}
    </div>
  );
}

/** Posting runs in scheduled pages. A stopped run can be retried; after a one-line failure the retry skips that line. */
function PostingPanel({ t, branchId, review, ...focus }: { t: CountCopy; branchId: Id<"branches">; review: CountReview } & Focus) {
  const retryCountPosting = useMutation(api.commerce.stockCount.retryCountPosting);
  const ref = useFocusOn(focus);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { posting } = review;
  const fullScope = review.scope.kind === "branch" && !review.partial;

  async function retry() {
    setBusy(true);
    setFailure(null);
    try { await retryCountPosting({ branchId, sessionId: review._id }); } catch (error) { setFailure(countError(t, error).text); } finally { setBusy(false); }
  }

  return (
    <div ref={ref} tabIndex={-1} className="grid gap-3 outline-none" data-testid="count-posting">
      {posting.approvedByLabel && posting.approvedAt ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {t("posting.approvedBy", { name: posting.approvedByLabel, time: staffDateTime(posting.approvedAt) })}
          {posting.selfApproved ? <StatusBadge tone="muted" label={t("review.selfApproved")} /> : null}
        </p>
      ) : null}
      {posting.stopped ? (
        <Callout
          tone="danger" role="alert" title={t("posting.stopped")}
          action={review.permissions.canRetryPosting ? (
            <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void retry()}>
              {busy ? <Spinner label={t("save.retry")} className="text-current" /> : null}
              {posting.skipsLineOnRetry ? t("posting.retrySkip") : t("save.retry")}
            </Button>
          ) : undefined}
        >
          <span className="block">{t("posting.stoppedBody", { count: posting.posted })}</span>
          {posting.skipsLineOnRetry ? (
            <span className="mt-1 block font-medium">{fullScope ? t("posting.skipWarningFull") : t("posting.skipWarning")}</span>
          ) : null}
        </Callout>
      ) : (
        <div className="flex items-center gap-3" role="status">
          <Spinner label={t("posting.title")} />
          <div className="grid gap-0.5">
            <span className="text-sm font-semibold">{t("posting.title")}</span>
            <span className="text-sm text-muted-foreground">{t("posting.progress", { count: posting.posted })}</span>
          </div>
        </div>
      )}
      {failure ? <Callout tone="danger" role="alert">{failure}</Callout> : null}
    </div>
  );
}
