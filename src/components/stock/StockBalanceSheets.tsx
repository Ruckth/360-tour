import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Check, Eye, EyeOff } from "lucide-react";
import { useMemo, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import {
  Callout,
  EditorSheet,
  FieldError,
  NumberField,
  SheetForm,
} from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/shared/format";
import {
  ADJUST_ADD_REASONS,
  ADJUST_REMOVE_REASONS,
  COUNT_VARIANCE_CHIPS,
  formatSignedDelta,
  parseStockError,
  parseWholeQuantity,
  STOCK_MAX_LINES,
  stockLotHref,
} from "./stock-format";
import { readBlindCountPref, writeBlindCountPref } from "./count-blind-pref";
import { SheetScanCheck } from "./scan/SheetScanCheck";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { countAsReviewed, heldLinesError, OpenCountCallout, useQuickCountLines, type CountPosted } from "./StockOpenCount";
import { PostWarning } from "./PostWarning";
import { useOpeningGuard } from "./use-opening-guard";
import { UnansweredPost, useSecondTapGuard, useStockPost } from "./use-stock-post";
import { useQueryStatus } from "@/shared/convex/use-query-status";

export { BranchStockAccessSheet } from "./BranchStockAccessSheet";
export { OpeningStockSheet } from "./OpeningStockSheet";

type BalanceRow = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];

/** Items this sheet can't change because their units live in lots, with the way to each item's lots. */
function LotItemsCallout({ title, lead, items, returnTo }: { title: string; lead: boolean; items: readonly BalanceRow[]; returnTo?: string }) {
  const t = useTranslations("Commerce.stock.balances.row");
  return (
    <Callout tone="info" title={title}>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {items.map((row) => (
          <ButtonLink key={row.variantId} href={stockLotHref(row.variantId, returnTo)} size="sm" variant="outline" className="h-auto min-h-11 whitespace-normal py-1.5 text-left sm:min-h-9">
            {lead ? t("openLots") : t("viewLots")}: {row.productName} · {row.label}
          </ButtonLink>
        ))}
      </div>
    </Callout>
  );
}

/** With nothing to show it keeps its place, unseen: a row that changes shape as a field is left loses the focus. */
function VarianceBadge({ delta }: { delta: number | null }) {
  return (
    <StatusBadge
      tone={!delta ? "success" : delta < 0 ? "danger" : "info"}
      label={delta === null ? "—" : delta === 0 ? "Matches" : formatSignedDelta(delta)}
      className={delta === null ? "invisible" : undefined}
    />
  );
}

export function StockCountSheet({
  branchId,
  branchName,
  items,
  liveItems,
  staffKey,
  scopeLabel,
  lead = false,
  returnTo,
  hasMore = false,
  onClose,
  onSuccess,
}: {
  branchId: Id<"branches">;
  branchName: string;
  /** Every item to count, however many: the sheet takes the first 50 it can post. */
  items: BalanceRow[];
  liveItems: readonly BalanceRow[];
  staffKey?: string | null;
  scopeLabel?: string;
  /** Stock leads count lots; everyone else only looks at them. */
  lead?: boolean;
  returnTo?: string;
  /** The list these came from has more that isn't loaded. */
  hasMore?: boolean;
  onClose: () => void;
  /** `rest` is what didn't fit in this sheet. */
  onSuccess: (posted: CountPosted, rest: BalanceRow[]) => void;
}) {
  const t = useTranslations("Commerce.stock.balances.count");
  const { renew, send, unanswered, inDoubt, preview: readPreview } = useStockPost<CountPosted>("stock-count");
  // Freeze ordered targets at launch so live list updates cannot reorder rows
  const [trackedItems] = useState<BalanceRow[]>(() => items.filter((item) => item.lotTracked));
  const [openedItems] = useState<BalanceRow[]>(() => items.filter((item) => !item.lotTracked));
  const defaultBlind = useMemo(() => openedItems.slice(0, STOCK_MAX_LINES).some((item) => item.needsRecount), [openedItems]);

  // Pin stock revisions when the sheet opens so live changes require explicit review
  const [reviewedByVariant, setReviewedByVariant] = useState<Record<string, { revision: number; onHand: number }>>(() =>
    Object.fromEntries(openedItems.map((item) => [item.variantId, { revision: item.revision, onHand: item.onHand }])),
  );
  const [blindCount, setBlindCount] = useState<boolean>(() => readBlindCountPref(defaultBlind, staffKey));
  const [counts, setCounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(openedItems.map((item) => [item.variantId, ""])),
  );
  // Items an open round holds are left out before the sheet is cut to the lines one post takes.
  const { round, held, lines, pending, unknown, mayShow, inRound, rest } = useQuickCountLines(branchId, openedItems);
  // Only the server can say a reason is needed while the open-count lookup has failed.
  const [reasonAsked, setReasonAsked] = useState(false);
  // The line whose field has the focus.
  const [onLine, setOnLine] = useState<string | null>(null);
  // The lookup's answer takes a held line off the sheet only while it is blank and nobody is on it. Nothing else takes
  // one off, so no line goes as it is typed on or left.
  const [answer, setAnswer] = useState(() => ({ held, gone: new Set<string>() }));
  if (answer.held !== held) {
    const goes = lines.filter(({ variantId }) => held.has(variantId) && variantId !== onLine && !(counts[variantId] ?? "").trim());
    setAnswer({ held, gone: new Set(goes.map((item) => item.variantId)) });
  }
  const countableItems = useMemo(() => lines.filter((item) => !answer.gone.has(item.variantId)), [lines, answer]);
  const [reason, setReason] = useState("");
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const secondTap = useSecondTapGuard();
  // Fields left since their last keystroke: a blind count shows the expected number for these only.
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const dirty = Object.values(counts).some((val) => val.trim() !== "") || reason.trim() !== "";
  const { requestClose } = useStockDirtyGuard(dirty, onClose, saving);

  function quantityOf(variantId: string) {
    const parsed = parseWholeQuantity(counts[variantId] ?? "", { allowZero: true });
    return parsed.ok ? parsed.value : undefined;
  }

  // Only the lines with something typed are posted: a blank one is left as it is, never taken as 0.
  const filledItems = countableItems.filter((item) => (counts[item.variantId] ?? "").trim() !== "");
  const validLines = filledItems.length > 0 && filledItems.every((item) => quantityOf(item.variantId) !== undefined)
    ? filledItems.map((item) => ({ variantId: item.variantId, quantity: quantityOf(item.variantId)! }))
    : null;

  // Only lines that may show their number are previewed: a preview reads the number on hand.
  const previewLines = validLines?.filter((line) => mayShow(line.variantId));
  const previewArgs = previewLines?.length ? { branchId, kind: "count" as const, lines: previewLines } : null;
  const previewResult = useQueryStatus(api.commerce.stock.previewOperation, previewArgs ?? "skip");
  const previewError = previewResult.error ?? null;
  const preview = previewResult.data ?? undefined;

  const liveByVariant = useMemo(() => {
    const map = new Map<string, { revision: number; onHand: number }>();
    for (const row of liveItems) {
      map.set(row.variantId, { revision: row.revision, onHand: row.onHand });
    }
    if (preview) {
      for (const line of preview.lines) {
        map.set(line.variantId, { revision: line.revision, onHand: line.before });
      }
    }
    return map;
  }, [liveItems, preview]);

  const staleEntries = useMemo(() => {
    const changed: { item: BalanceRow; reviewed: { revision: number; onHand: number }; live: { revision: number; onHand: number } }[] = [];
    // An unanswered post may be what moved the balance: it is sent again first.
    if (unanswered) return changed;
    for (const item of countableItems) {
      if (held.has(item.variantId)) continue;
      const reviewed = reviewedByVariant[item.variantId];
      const live = liveByVariant.get(item.variantId);
      if (reviewed && live && live.revision !== reviewed.revision) {
        changed.push({ item, reviewed, live });
      }
    }
    return changed;
  }, [countableItems, held, reviewedByVariant, liveByVariant, unanswered]);
  // The banner tells of every line that moved; only one that is being posted holds the post back.
  const staleFilled = staleEntries.some((entry) => filledItems.includes(entry.item));

  function differs(item: BalanceRow) {
    if (held.has(item.variantId)) return false;
    const value = quantityOf(item.variantId);
    return value !== undefined && value !== (reviewedByVariant[item.variantId]?.onHand ?? item.onHand);
  }

  function isLineRevealed(variantId: string) {
    return mayShow(variantId) && (!blindCount || (seen.has(variantId) && quantityOf(variantId) !== undefined));
  }

  // Every tally is of what can be counted here: a line an open round holds is in none of them.
  const openItems = countableItems.filter((item) => !held.has(item.variantId));
  const openFilled = filledItems.filter((item) => !held.has(item.variantId));
  const enteredCount = openFilled.filter((item) => quantityOf(item.variantId) !== undefined).length;
  const varianceCount = openFilled.filter(differs).length;
  // What the screen may say: a blind count speaks only of the lines whose fields have been left.
  const allShown = openFilled.every((item) => isLineRevealed(item.variantId));
  const shownVariance = openFilled.filter((item) => isLineRevealed(item.variantId) && differs(item)).length;
  const serverNeedsReason = !staleFilled && Boolean(preview?.requiresReason);
  const showReason = reasonAsked || shownVariance > 0 || (allShown && serverNeedsReason);
  const useCompactGrid = openedItems.length > 3;
  const blank = openItems.filter((item) => !filledItems.includes(item));
  const openLines = validLines?.filter((line) => !held.has(line.variantId)) ?? [];
  const only = openLines.length === 1 ? { before: reviewedByVariant[openLines[0].variantId].onHand, after: openLines[0].quantity } : null;
  const submitLabel = !openLines.length ? t("post")
    : !allShown ? (only ? t("post") : t("postCounts", { count: openLines.length }))
    : only ? (varianceCount ? t("set", { before: formatNumber(only.before), after: formatNumber(only.after) }) : t("confirm", { quantity: formatNumber(only.after) }))
    : varianceCount ? t("postCounts", { count: openLines.length }) : t("confirmMany", { count: openLines.length });
  const summary = filledItems.length > 0 && pending ? t("checking")
    : openFilled.length > 0 && blank.length > 0
    ? [
      t(blank.every((item) => item.needsRecount) ? "blankFlagged" : "blank", { count: blank.length }),
      allShown && varianceCount > 0 ? t("differ", { changed: varianceCount }) : "",
    ].filter(Boolean).join(" · ")
    : openItems.length > 1
      ? allShown ? t("progress", { entered: enteredCount, total: openItems.length, changed: varianceCount })
        : t("progressHidden", { entered: enteredCount, total: openItems.length })
      : null;

  function toggleBlindCount() {
    setBlindCount((current) => {
      const next = !current;
      writeBlindCountPref(next, staffKey);
      return next;
    });
  }

  function reveal(variantIds: string[]) {
    if (blindCount && countableItems.some((item) => variantIds.includes(item.variantId) && !seen.has(item.variantId) && mayShow(item.variantId) && differs(item))) {
      secondTap.arm();
    }
    setSeen((current) => new Set([...current, ...variantIds]));
  }

  function acceptUpdatedBalances() {
    setReviewedByVariant((current) => {
      const next = { ...current };
      for (const entry of staleEntries) {
        next[entry.item.variantId] = entry.live;
      }
      return next;
    });
    setError("");
    renew();
  }

  function handleQtyChange(variantId: string, val: string) {
    setCounts((current) => ({ ...current, [variantId]: val }));
    setSeen((current) => {
      if (!current.has(variantId)) return current;
      const next = new Set(current);
      next.delete(variantId);
      return next;
    });
    setLineErrors((current) => {
      if (!current[variantId]) return current;
      const next = { ...current };
      delete next[variantId];
      return next;
    });
    renew();
  }

  function handleFieldKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    const nextItem = countableItems[index + 1];
    if (!nextItem) return;
    event.preventDefault();
    document.getElementById(`count-qty-${nextItem.variantId}`)?.focus();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving || secondTap.tooSoon()) return;
    setError("");
    // A post that got no answer goes again exactly as it was, whatever the screen says now: it may have gone through,
    // and the same key can't post it twice.
    if (unanswered) {
      setSaving(true);
      try {
        onSuccess((await send(unanswered.args, unanswered.result)).result, rest);
      } catch (cause) {
        setError(cause instanceof UnansweredPost ? "" : parseStockError(cause, t("failed")).message);
        setSaving(false);
      }
      return;
    }
    const nextErrors: Record<string, string> = {};
    let firstInvalidId: string | undefined;
    for (const item of filledItems) {
      const check = parseWholeQuantity(counts[item.variantId] ?? "", { allowZero: true, label: "Counted quantity" });
      if (!check.ok) {
        nextErrors[item.variantId] = check.error;
        firstInvalidId ??= `count-qty-${item.variantId}`;
      }
    }
    setLineErrors(nextErrors);
    if (firstInvalidId) {
      document.getElementById(firstInvalidId)?.focus();
      return;
    }
    if (!validLines || pending) return;
    // A round holds a typed line: said here, before anything reads or asks about its number.
    const inOpenCount = filledItems.filter((item) => held.has(item.variantId));
    if (round && inOpenCount.length > 0) {
      setError(heldLinesError(t("inRound", { scope: round.scopeLabel }), inOpenCount));
      return;
    }
    if (previewError) {
      setError(parseStockError(previewError, t("failed")).message);
      return;
    }
    if (staleFilled) {
      setError(t("stale"));
      return;
    }
    // A number that differs and hasn't been shown yet is shown first: it isn't posted on the tap that reveals it.
    const unseen = !unknown && filledItems.some((item) => differs(item) && !isLineRevealed(item.variantId));
    flushSync(() => reveal(filledItems.map((item) => item.variantId)));
    if (!unknown && (varianceCount > 0 || serverNeedsReason) && !reason.trim()) {
      askForReason();
      return;
    }
    if (unseen) {
      setError(t("checkFirst"));
      return;
    }

    setSaving(true);
    try {
      // A quick typist posts before the live preview lands: read it once and carry on.
      const current = unknown ? countAsReviewed(validLines, reviewedByVariant) : preview ?? await readPreview(previewArgs!);
      if (current.lines.some((line) => line.revision !== reviewedByVariant[line.variantId].revision)) {
        setError(t("stale"));
        setSaving(false);
        return;
      }
      if (!unknown && current.requiresReason && !reason.trim()) {
        askForReason();
        setSaving(false);
        return;
      }
      const { result } = await send({
        branchId,
        kind: "count",
        reason: current.requiresReason ? reason.trim() : undefined,
        reasonCode: current.requiresReason ? "count_variance" : "verified_count",
        lines: current.lines.map((line) => ({
          variantId: line.variantId,
          quantity: line.quantity,
          expectedRevision: reviewedByVariant[line.variantId].revision,
        })),
      }, { lines: current.lines });
      onSuccess(result, rest);
    } catch (cause) {
      setSaving(false);
      if (!(cause instanceof UnansweredPost) && parseStockError(cause, "").payload?.code === "STOCK_REASON_REQUIRED") {
        flushSync(() => setReasonAsked(true));
        askForReason();
        return;
      }
      setError(cause instanceof UnansweredPost ? "" : parseStockError(cause, t("failed")).message);
    }
  }

  function askForReason() {
    setError(t("reasonNeeded"));
    document.getElementById("count-reason")?.focus();
  }

  // Said above the button until it is known whether the post that got no answer went through.
  const warning = inDoubt && !saving ? t(unanswered ? "unanswered" : "inDoubt") : null;

  const lotItems = trackedItems.length > 0 ? (
    <LotItemsCallout title={lead ? t("lots") : t("lotsLead")} lead={lead} items={trackedItems} returnTo={returnTo} />
  ) : null;

  return (
    <EditorSheet
      open
      wide={useCompactGrid}
      onClose={requestClose}
      onOpenAutoFocus={(event) => {
        const first = document.getElementById(`count-qty-${countableItems[0]?.variantId}`);
        if (!first) return;
        event.preventDefault();
        first.focus();
      }}
      header={
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <SheetTitle>{t("title", { branch: branchName })}</SheetTitle>
            <SheetDescription>
              {scopeLabel ? `${scopeLabel} · ` : ""}
              {t("hint")}
            </SheetDescription>
          </div>
          {countableItems.length > 0 ? (
            <Button
              type="button"
              variant={blindCount ? "secondary" : "outline"}
              size="sm"
              aria-pressed={blindCount}
              onClick={toggleBlindCount}
              className="shrink-0"
            >
              {blindCount ? <EyeOff aria-hidden className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
              {t("blind")}
            </Button>
          ) : null}
        </div>
      }
    >
      {/* Keeps the field focused through a tap on the post button, so nothing moves or changes under the finger. */}
      <div className="contents" onMouseDown={keepFocusOnSubmit}>
        <SheetForm
          onSubmit={handleSubmit}
          onCancel={requestClose}
          saving={saving}
          error={error}
          compact={useCompactGrid}
          submitLabel={submitLabel}
          submitDisabled={!unanswered && (filledItems.length === 0 || pending)}
          readOnly={countableItems.length === 0}
          footerSummary={summary || warning ? (
            <>
              {warning ? <PostWarning>{warning}</PostWarning> : null}
              {summary ? <span className="tabular-nums">{summary}</span> : null}
            </>
          ) : undefined}
        >
          <SheetScanCheck branchId={branchId} />
          {round ? <OpenCountCallout round={round} items={inRound} /> : null}
          {countableItems.length > 0 && (rest.length > 0 || hasMore) ? (
            <p role="status" className="text-xs text-muted-foreground">{t("moreWaiting", { count: countableItems.length })}</p>
          ) : null}
          {/* With nothing to type here, the lot items are the whole sheet; otherwise they follow the fields. */}
          {countableItems.length === 0 ? lotItems : null}

          {staleEntries.length > 0 ? (
            <StockStaleBanner
              title="Stock balance changed while counting"
              description={`${staleEntries
                .map((entry) =>
                  isLineRevealed(entry.item.variantId)
                    ? `${entry.item.productName} (${entry.reviewed.onHand} → ${entry.live.onHand})`
                    : `${entry.item.productName} (balance updated)`,
                )
                .join(", ")}. Your typed counts are preserved — update Expected to reconcile against the live balance.`}
              actionLabel={
                staleEntries.length === 1
                  ? isLineRevealed(staleEntries[0].item.variantId)
                    ? `Use new balance (${staleEntries[0].live.onHand})`
                    : "Use updated balance"
                  : `Use updated balances (${staleEntries.length})`
              }
              onReview={acceptUpdatedBalances}
            />
          ) : null}

          {previewError && !unanswered ? (
            <Callout tone="warning" role="alert" title="Cannot preview stock count">
              {parseStockError(previewError, "Check the entered quantities and try again.").message}
            </Callout>
          ) : null}

          {countableItems.length > 0 ? (
            <>
              {useCompactGrid ? (
                <div className="overflow-hidden rounded-lg border border-border">
                  <table role="table" className="block w-full text-left text-sm sm:table">
                    <thead className="hidden border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground sm:table-header-group">
                      <tr>
                        <th scope="col" className="px-3 py-2">Item</th>
                        <th scope="col" className="w-24 px-2 py-2 text-right">Expected</th>
                        <th scope="col" className="w-28 px-2 py-2">Counted</th>
                        <th scope="col" className="w-32 px-3 py-2 text-right">Variance</th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup" className="block divide-y divide-border sm:table-row-group">
                      {countableItems.map((item, idx) => {
                        const reviewed = reviewedByVariant[item.variantId] ?? { revision: item.revision, onHand: item.onHand };
                        const live = liveByVariant.get(item.variantId);
                        const isLineStale = Boolean(live && live.revision !== reviewed.revision);
                        const rawVal = counts[item.variantId] ?? "";
                        const inlineParse = rawVal.trim()
                          ? parseWholeQuantity(rawVal, { allowZero: true, label: "Counted quantity" })
                          : null;
                        const parsedValue = inlineParse?.ok ? inlineParse.value : undefined;
                        const fieldError = lineErrors[item.variantId] ?? (inlineParse && !inlineParse.ok ? inlineParse.error : undefined);
                        const showExpected = isLineRevealed(item.variantId);
                        const delta = parsedValue !== undefined ? parsedValue - reviewed.onHand : null;
                        const inputId = `count-qty-${item.variantId}`;
                        const errorId = `${inputId}-error`;
                        return (
                          <tr key={item.variantId} role="row" className={cn("grid grid-cols-3 items-end gap-x-2 gap-y-2 p-3 sm:table-row sm:p-0", fieldError && "bg-destructive/5")}>
                            <td role="cell" className="col-span-full min-w-0 align-middle sm:px-3 sm:py-1.5">
                              <span className="block wrap-anywhere text-sm font-medium leading-tight text-foreground">
                                {item.productName}
                              </span>
                              <span className="block wrap-anywhere text-xs leading-tight text-muted-foreground">
                                {item.label}
                                {item.sku ? ` · ${item.sku}` : ""}
                              </span>
                              <FieldError id={errorId}>{fieldError}</FieldError>
                            </td>
                            <td role="cell" className="min-w-0 self-center align-middle font-mono text-xs tabular-nums text-muted-foreground sm:px-2 sm:py-1.5 sm:text-right">
                              <span className="mb-1 block font-sans sm:hidden">Expected</span>
                              <strong className="text-foreground" aria-label={showExpected || !blindCount ? undefined : "Hidden in blind count"}>
                                {showExpected ? reviewed.onHand : "—"}
                              </strong>
                              {showExpected && isLineStale && live ? (
                                <span className="block text-[11px] text-amber-700 dark:text-amber-300">
                                  live: {live.onHand}
                                </span>
                              ) : null}
                            </td>
                            <td role="cell" className="min-w-0 align-middle sm:px-2 sm:py-1.5">
                              <Label htmlFor={inputId} className="mb-1 block text-xs sm:hidden">Counted</Label>
                              <NumberField
                                id={inputId}
                                aria-label={`Counted quantity for ${item.productName} ${item.label}`}
                                data-scan-name={`${item.productName} · ${item.label}`}
                                value={rawVal}
                                placeholder="0"
                                enterKeyHint={idx < countableItems.length - 1 ? "next" : "done"}
                                className="h-11 text-base sm:h-8 sm:text-sm"
                                aria-invalid={fieldError ? true : undefined}
                                aria-describedby={fieldError ? errorId : undefined}
                                onKeyDown={(event) => handleFieldKeyDown(idx, event)}
                                onFocus={() => setOnLine(item.variantId)}
                                onBlur={() => { setOnLine(null); reveal([item.variantId]); }}
                                onChange={(event) => handleQtyChange(item.variantId, event.target.value)}
                              />
                            </td>
                            <td role="cell" className="min-w-0 self-center text-right align-middle sm:px-3 sm:py-1.5">
                              <span className="mb-1 block text-xs text-muted-foreground sm:hidden">Variance</span>
                              <div className="inline-flex flex-col items-end gap-0.5">
                                <VarianceBadge delta={showExpected ? delta : null} />
                                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                                  {showExpected && delta !== null ? `${reviewed.onHand} → ${parsedValue}` : "—"}
                                </span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <ul className="grid gap-3">
                  {countableItems.map((item, idx) => {
                    const reviewed = reviewedByVariant[item.variantId] ?? { revision: item.revision, onHand: item.onHand };
                    const live = liveByVariant.get(item.variantId);
                    const isLineStale = Boolean(live && live.revision !== reviewed.revision);
                    const rawVal = counts[item.variantId] ?? "";
                    const inlineParse = rawVal.trim()
                      ? parseWholeQuantity(rawVal, { allowZero: true, label: "Counted quantity" })
                      : null;
                    const parsedValue = inlineParse?.ok ? inlineParse.value : undefined;
                    const fieldError = lineErrors[item.variantId] ?? (inlineParse && !inlineParse.ok ? inlineParse.error : undefined);
                    const showExpected = isLineRevealed(item.variantId);
                    const delta = parsedValue !== undefined ? parsedValue - reviewed.onHand : null;
                    const inputId = `count-qty-${item.variantId}`;
                    const errorId = `${inputId}-error`;
                    return (
                      <li
                        key={item.variantId}
                        className={cn(
                          "grid gap-2.5 rounded-lg border border-border bg-card p-3.5",
                          fieldError && "border-destructive/60",
                        )}
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium text-foreground">{item.productName}</p>
                            <p className="text-xs text-muted-foreground">
                              {item.label}
                              {item.sku ? ` · ${item.sku}` : ""}
                            </p>
                          </div>
                          <span className="w-full text-right font-mono text-xs text-muted-foreground">
                            <span>{showExpected ? "Expected: " : blindCount ? t("blind") : "\u00a0"}</span>
                            <strong className="text-foreground">{showExpected ? reviewed.onHand : "\u00a0"}</strong>
                            {showExpected && isLineStale && live ? (
                              <span className="ml-1.5 text-amber-700 dark:text-amber-300">
                                (live: {live.onHand})
                              </span>
                            ) : null}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-end justify-between gap-3">
                          <div className="grid min-w-44 flex-1 gap-1.5 sm:max-w-xs">
                            <Label htmlFor={inputId}>Shelf count</Label>
                            <NumberField
                              id={inputId}
                              data-scan-name={`${item.productName} · ${item.label}`}
                              value={rawVal}
                              placeholder="Enter counted units"
                              enterKeyHint={idx < countableItems.length - 1 ? "next" : "done"}
                              onKeyDown={(event) => handleFieldKeyDown(idx, event)}
                              aria-invalid={fieldError ? true : undefined}
                              aria-describedby={fieldError ? errorId : undefined}
                              onFocus={() => setOnLine(item.variantId)}
                              onBlur={() => { setOnLine(null); reveal([item.variantId]); }}
                              onChange={(event) => handleQtyChange(item.variantId, event.target.value)}
                            />
                            <FieldError id={errorId}>{fieldError}</FieldError>
                          </div>

                          {/* Its own line, there before it has anything to say, so showing it moves nothing. */}
                          <div className={cn("flex w-full flex-wrap items-center justify-end gap-2", !(showExpected && delta !== null) && "invisible")}>
                            <span className="font-mono text-xs tabular-nums text-muted-foreground">
                              {showExpected && delta !== null ? `${reviewed.onHand} → ${parsedValue}` : "—"}
                            </span>
                            <VarianceBadge delta={showExpected ? delta : null} />
                            {item.needsRecount ? (
                              <span className="w-full text-right text-xs text-muted-foreground">Clears Needs recount</span>
                            ) : null}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {showReason ? (
                <ReasonField
                  id="count-reason"
                  label={t("reason")}
                  chipsLabel={t("reasonChips")}
                  value={reason}
                  onChange={(value) => {
                    setReason(value);
                    setError("");
                    renew();
                  }}
                  chips={COUNT_VARIANCE_CHIPS}
                  placeholder={t("reasonPlaceholder")}
                  className="motion-safe:animate-[toast-in_180ms_ease-out]"
                />
              ) : null}
            </>
          ) : null}
          {countableItems.length > 0 ? lotItems : null}
        </SheetForm>
      </div>
    </EditorSheet>
  );
}

function keepFocusOnSubmit(event: MouseEvent) {
  if ((event.target as Element).closest('button[type="submit"]')) event.preventDefault();
}

const WRITE_OFF_CODES = new Set(["damaged", "expired", "lost"]);

/** What a write-off or an add-back posted: `kind` is the movement's, as Undo asks for it. */
export type AdjustPosted = {
  operationId: Id<"stockOperations">;
  kind: "adjust" | "write_off";
  quantity: number;
  before: number;
  after: number;
};
type AdjustResult = Omit<AdjustPosted, "operationId">;

/**
 * Takes units off an item (Write off) or puts found ones back (Add stock back). Both post the `adjust` operation: with
 * Damaged, Expired or Lost the server records a write-off.
 */
export function StockAdjustSheet({
  branchId,
  branchName,
  item,
  direction,
  liveItem,
  returnTo,
  onClose,
  onSuccess,
}: {
  branchId: Id<"branches">;
  branchName: string;
  item: BalanceRow;
  direction: "remove" | "add";
  liveItem?: BalanceRow;
  returnTo?: string;
  onClose: () => void;
  onSuccess: (posted: AdjustPosted) => void;
}) {
  const t = useTranslations("Commerce.stock.balances.adjust");
  const { renew, send, unanswered, inDoubt, preview: readPreview } = useStockPost<AdjustResult>("stock-adjust");
  // Pin stock balance revision when sheet opens so live changes require explicit review
  const [reviewedBalance, setReviewedBalance] = useState<{ revision: number; onHand: number }>(() => ({
    revision: item.revision,
    onHand: item.onHand,
  }));
  const [qtyText, setQtyText] = useState("1");
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Opens with 1 filled in: the second tap of a double tap on the row's button isn't a press of the sheet's.
  const justOpened = useOpeningGuard(true);

  const dirty = qtyText.trim() !== "1" || note.trim() !== "" || reasonCode !== "";
  const { requestClose } = useStockDirtyGuard(dirty, onClose, saving);

  const removing = direction === "remove";
  const isLotTracked = liveItem?.lotTracked ?? item.lotTracked;
  const reasonOptions = removing ? ADJUST_REMOVE_REASONS : ADJUST_ADD_REASONS;
  const parsedQty = parseWholeQuantity(qtyText, { allowZero: false, label: t("units") });
  const signedDelta = parsedQty.ok && parsedQty.value ? (removing ? -parsedQty.value : parsedQty.value) : null;

  const previewArgs = !isLotTracked && signedDelta !== null && reasonCode ? {
    branchId,
    kind: "adjust" as const,
    lines: [{ variantId: item.variantId, quantity: signedDelta }],
    reasonCode,
    reason: note.trim() || reasonCode,
  } : null;
  const previewResult = useQueryStatus(api.commerce.stock.previewOperation, previewArgs ?? "skip");
  const previewError = previewResult.error ?? null;
  const preview = previewResult.data ?? undefined;

  const live = { revision: preview?.lines[0]?.revision ?? liveItem?.revision ?? item.revision, onHand: preview?.lines[0]?.before ?? liveItem?.onHand ?? item.onHand };
  // An unanswered post may be what moved the balance: it is sent again first.
  const isStale = !unanswered && !saving && live.revision !== reviewedBalance.revision;

  const qtyError = parsedQty.ok ? undefined : parsedQty.error;
  const after = signedDelta === null ? null : reviewedBalance.onHand + signedDelta;
  const exceeds = removing && after !== null && after < 0;

  function edit(change: () => void) {
    change();
    setError("");
    renew();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (justOpened() || saving) return;
    setError("");
    // A post that got no answer goes again exactly as it was, before any check: it may already have taken the units.
    if (unanswered) {
      setSaving(true);
      try {
        const again = await send(unanswered.args, unanswered.result);
        onSuccess({ operationId: again.operationId, ...again.result });
      } catch (cause) {
        setError(cause instanceof UnansweredPost ? "" : parseStockError(cause, t("failed")).message);
        setSaving(false);
      }
      return;
    }
    const refuse = (message: string, field: string) => {
      setError(message);
      document.querySelector<HTMLElement>(field)?.focus();
    };
    if (signedDelta === null || after === null) return refuse(qtyError ?? t("unitsNeeded"), "#adjust-qty");
    if (exceeds) return refuse(t("exceeds", { quantity: formatNumber(reviewedBalance.onHand) }), "#adjust-qty");
    const reasonLabel = reasonOptions.find((option) => option.code === reasonCode)?.label;
    if (!reasonLabel || !previewArgs) return refuse(t("reasonNeeded"), 'input[name="adjust-reason"]');
    if (reasonCode === "other" && !note.trim()) return refuse(t("noteNeeded"), "#adjust-note");
    if (isStale) return setError(t("staleFirst"));
    if (previewError) return refuse(parseStockError(previewError, t("failed")).message, "#adjust-qty");

    setSaving(true);
    try {
      // A quick tap posts before the live preview lands: read it once and carry on.
      const [line] = (preview ?? await readPreview(previewArgs)).lines;
      if (line.revision !== reviewedBalance.revision) {
        setError(t("staleFirst"));
        setSaving(false);
        return;
      }
      const { operationId, result } = await send({
        branchId,
        kind: "adjust",
        reasonCode,
        reason: note.trim() ? `${reasonLabel}: ${note.trim()}` : reasonLabel,
        lines: [{ variantId: item.variantId, quantity: signedDelta, expectedRevision: reviewedBalance.revision }],
      }, {
        kind: removing && WRITE_OFF_CODES.has(reasonCode) ? "write_off" : "adjust",
        quantity: Math.abs(signedDelta), before: line.before, after: line.after,
      });
      onSuccess({ operationId, ...result });
    } catch (cause) {
      setError(cause instanceof UnansweredPost ? "" : parseStockError(cause, t("failed")).message);
      setSaving(false);
    }
  }

  // Said above the button until it is known whether the post that got no answer went through.
  const warning = inDoubt && !saving ? t(unanswered ? "unanswered" : "inDoubt") : null;
  const quantity = formatNumber(Math.abs(signedDelta ?? 0));
  return (
    <EditorSheet
      open
      onClose={requestClose}
      header={
        <>
          <SheetTitle>{t(removing ? "writeOffTitle" : "addTitle", { branch: branchName })}</SheetTitle>
          <SheetDescription>
            {item.productName} · {item.label}
            {item.sku ? ` (${item.sku})` : ""}
          </SheetDescription>
        </>
      }
    >
      <SheetForm
        onSubmit={handleSubmit}
        onCancel={requestClose}
        saving={saving}
        error={error}
        footerSummary={warning ? <PostWarning>{warning}</PostWarning> : undefined}
        compact
        submitLabel={signedDelta === null ? t(removing ? "writeOff" : "add") : t(removing ? "writeOffUnits" : "addUnits", { quantity })}
        readOnly={isLotTracked}
      >
        <SheetScanCheck branchId={branchId} />
        {isLotTracked ? (
          <LotItemsCallout title={t("lots")} lead items={[item]} returnTo={returnTo} />
        ) : (
          <>
            {isStale ? (
              <StockStaleBanner
                title={t("staleTitle")}
                description={t("staleText", { before: formatNumber(reviewedBalance.onHand), after: formatNumber(live.onHand) })}
                actionLabel={t("staleReview")}
                onReview={() => edit(() => setReviewedBalance(live))}
              />
            ) : null}

            <div className="grid gap-1.5">
              <Label htmlFor="adjust-qty">{t("units")}</Label>
              <div className="flex flex-wrap items-center gap-3">
                <div className="w-36 shrink-0">
                  <NumberField
                    id="adjust-qty"
                    data-scan-name={`${item.productName} · ${item.label}`}
                    value={qtyText}
                    className="min-h-11"
                    aria-invalid={qtyError || exceeds ? true : undefined}
                    aria-describedby={qtyError || exceeds ? "adjust-qty-error" : "adjust-qty-result"}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => edit(() => setQtyText(event.target.value))}
                  />
                </div>
                {after !== null && signedDelta !== null && !exceeds ? (
                  <p id="adjust-qty-result" aria-live="polite" className="inline-flex min-h-11 items-center gap-2 font-mono text-sm tabular-nums">
                    <span className="text-muted-foreground">
                      {reviewedBalance.onHand} → <strong className="text-foreground">{after}</strong>
                    </span>
                    <span className={cn("font-semibold", signedDelta < 0 ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300")}>
                      ({formatSignedDelta(signedDelta)})
                    </span>
                  </p>
                ) : null}
              </div>
              <FieldError id="adjust-qty-error">{qtyError ?? (exceeds ? t("exceeds", { quantity: formatNumber(reviewedBalance.onHand) }) : null)}</FieldError>
            </div>

            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-sm font-medium leading-none text-foreground">{t("reason")}</legend>
              <div className="flex flex-wrap gap-2">
                {reasonOptions.map((r) => {
                  const selected = reasonCode === r.code;
                  return (
                    <label
                      key={r.code}
                      className={cn(
                        "inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold whitespace-nowrap transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2",
                        selected
                          ? "border-foreground bg-foreground text-background shadow-sm"
                          : "border-border bg-muted text-foreground hover:border-foreground/40",
                      )}
                    >
                      <input
                        type="radio"
                        name="adjust-reason"
                        value={r.code}
                        checked={selected}
                        onChange={() => edit(() => setReasonCode(r.code))}
                        className="sr-only"
                      />
                      {selected ? <Check aria-hidden className="size-3.5 shrink-0" /> : null}
                      {t(`reasons.${r.code}`)}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {previewError && !exceeds && !unanswered ? (
              <Callout tone="warning" role="alert">{parseStockError(previewError, t("failed")).message}</Callout>
            ) : null}

            <div className="grid gap-1.5">
              <Label htmlFor="adjust-note">{t(reasonCode === "other" ? "noteRequired" : "note")}</Label>
              <Input
                id="adjust-note"
                className="min-h-11"
                value={note}
                onChange={(event) => edit(() => setNote(event.target.value))}
              />
            </div>
          </>
        )}
      </SheetForm>
    </EditorSheet>
  );
}
