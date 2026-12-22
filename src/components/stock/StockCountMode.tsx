import type { FunctionReturnType } from "convex/server";
import { useConvex } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, SkipForward, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  COUNT_VARIANCE_CHIPS,
  formatSignedDelta,
  parseStockError,
  parseWholeQuantity,
  STOCK_MAX_LINES,
} from "./stock-format";
import { readBlindCountPref, writeBlindCountPref } from "./count-blind-pref";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { countAsReviewed, heldLinesError, OpenCountCallout, OpenCountUnchecked, useQuickCountLines, type CountPosted } from "./StockOpenCount";
import { PostWarning } from "./PostWarning";
import { NoBarcodeMatch } from "./scan/NoBarcodeMatch";
import { ScanButton } from "./scan/ScanButton";
import { useLatest } from "./scan/use-latest";
import { useScanParticipant } from "./scan/scan-run";
import { useScanTarget, type ScanDoubt } from "./scan/use-scan-target";
import { UnansweredPost, useSecondTapGuard, useStockPost } from "./use-stock-post";
import { formatNumber } from "@/shared/format";
import { useQueryStatus } from "@/shared/convex/use-query-status";

type BalanceRow = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];
type ScanMatch = FunctionReturnType<typeof api.commerce.stockScan.find>[number];

export function StockCountMode({
  branchId,
  branchName,
  items,
  liveItems,
  staffKey,
  scopeLabel,
  batchInfo,
  hasMore = false,
  onClose,
  onSuccess,
}: {
  branchId: Id<"branches">;
  branchName: string;
  /** Every item to count, however many: the first 50 that can be posted are counted here. */
  items: BalanceRow[];
  liveItems: readonly BalanceRow[];
  staffKey?: string | null;
  scopeLabel?: string;
  batchInfo?: { batchNumber: number; totalBatches: number; remainingCount: number };
  /** The list these came from has more that isn't loaded. */
  hasMore?: boolean;
  onClose: () => void;
  /** `rest` is what didn't fit in this count. */
  onSuccess: (posted: CountPosted, rest: BalanceRow[]) => void;
}) {
  const t = useTranslations("Commerce.stock.balances.count");
  const { renew, send, unanswered, inDoubt, preview: readPreview } = useStockPost<CountPosted>("stock-count-mode");
  // Freeze ordered non-lot target snapshot at launch so live query updates never shift item index
  const [openedItems] = useState<BalanceRow[]>(() => items.filter((item) => !item.lotTracked));
  const defaultBlind = useMemo(() => openedItems.slice(0, STOCK_MAX_LINES).some((item) => item.needsRecount), [openedItems]);

  const [step, setStep] = useState<"counting" | "summary">("counting");
  // Into the lines fixed at opening, so a line the lookup takes away doesn't change which item is on screen.
  const [position, setPosition] = useState(0);
  const [blindCount, setBlindCount] = useState<boolean>(() => readBlindCountPref(defaultBlind, staffKey));
  const [reviewedByVariant, setReviewedByVariant] = useState<Record<string, { revision: number; onHand: number }>>(() =>
    Object.fromEntries(openedItems.map((item) => [item.variantId, { revision: item.revision, onHand: item.onHand }])),
  );
  // null records an explicit Skip. A quantity replaces it as soon as staff count the item.
  const [counts, setCounts] = useState<Record<string, string | null>>({});
  // Items an open round holds are left out before the count is cut to the lines one post takes.
  const { round, held, lines, pending, unknown, mayShow, inRound, rest } = useQuickCountLines(branchId, openedItems);
  // Only the server can say a reason is needed while the open-count lookup has failed.
  const [reasonAsked, setReasonAsked] = useState(false);
  // A held line goes only while it is blank and off screen: the one on screen stays until it is left.
  const countableItems = useMemo(
    () => lines.filter((item, line) => !held.has(item.variantId) || line === position || Boolean(counts[item.variantId]?.trim())),
    [lines, held, position, counts],
  );
  const index = Math.max(0, countableItems.indexOf(lines[position]));
  /** `at` counts the lines there are now. */
  const goTo = (at: number) => setPosition(lines.indexOf(countableItems[at]));
  const secondTap = useSecondTapGuard();
  const [reason, setReason] = useState("");
  // Items left (Next, Skip or leaving the field) since their last keystroke: a blind count shows the expected number for these only.
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const currentItem = countableItems[index];

  const tFind = useTranslations("Commerce.stock.count.find");
  const tScan = useTranslations("Commerce.stock.scan");
  const convex = useConvex();
  const lookups = useLatest();
  /** What a scan found, other than one item of this count. */
  const [found, setFound] = useState<{ code: string; matches: ScanMatch[] | "failed"; doubt?: ScanDoubt } | null>(null);
  /** A code scanned into the reason: it stays there, and this says so. */
  const [textScan, setTextScan] = useState<{ field: string; undo: () => void } | null>(null);
  // Said aloud after a scan: the focus is already in the box, so its new name is not read out.
  const [said, setSaid] = useState("");
  // Bumped to put the focus back after a scan, on the same item too.
  const [refocus, setRefocus] = useState(0);
  const selectNext = useRef(false);
  // A scan or its camera takes the focus from the field: that isn't leaving the item, so a blind count stays blind.
  const scanLeaving = useRef(false);

  useEffect(() => {
    if (step !== "counting") return;
    inputRef.current?.focus();
    if (selectNext.current) inputRef.current?.select();
    selectNext.current = false;
  }, [step, position, refocus]);

  /** Forgets a scan's answer and any lookup still on its way: the person has moved on by hand. */
  function dropScan() {
    lookups.cancel();
    setFound(null);
    setSaid("");
  }

  /** Goes to a found item of this count, ready to type over, without showing what was expected of it. */
  function showScanned(match: ScanMatch) {
    const at = countableItems.findIndex((item) => item.variantId === match.variantId);
    if (at < 0) return setFound({ code: found?.code ?? "", matches: [match] });
    setFound(null);
    setError("");
    if (at !== index || step !== "counting") {
      setSeen((current) => {
        const next = new Set(current);
        next.delete(match.variantId);
        return next;
      });
    }
    setSaid(tScan("found", { item: `${match.productName} · ${match.label}` }));
    selectNext.current = true;
    setStep("counting");
    goTo(at);
    setRefocus((turn) => turn + 1);
  }

  // The field is left before the lookup starts, so a number typed next can't go to the item scanned from.
  function leaveField() {
    scanLeaving.current = true;
    inputRef.current?.blur();
    scanLeaving.current = false;
  }

  async function scanned(code: string, doubt?: ScanDoubt) {
    leaveField();
    setFound(null);
    setSaid("");
    const answer = await lookups.run(() => convex.query(api.commerce.stockScan.find, { branchId, code }));
    if (!answer) return;
    if ("error" in answer) return setFound({ code, matches: "failed" });
    const [first] = answer.value;
    if (answer.value.length === 1 && countableItems.some((item) => item.variantId === first.variantId)) return showScanned(first);
    setFound({ code, matches: answer.value, doubt });
  }

  const scan = useScanTarget({
    onScan: (code, { doubt }) => void scanned(code, doubt),
    known: async (code) => (await convex.query(api.commerce.stockScan.find, { branchId, code })).length > 0,
    leave: leaveField,
    onTextScan: (_, read) => setTextScan(read),
  });
  // A barcode's digits must not stay as a shelf count, nor count as having typed one. Only the item in the box is put
  // back: this may come after other items were counted.
  useScanParticipant((_, into) => {
    const id = currentItem?.variantId;
    if (into === "text" || !id) return;
    const entered = counts[id];
    const left = seen.has(id);
    const problem = error;
    return (late) => {
      setCounts((current) => {
        const next = { ...current };
        if (entered === undefined) delete next[id];
        else next[id] = entered;
        return next;
      });
      setSeen((current) => {
        const next = new Set(current);
        if (left) next.add(id);
        else next.delete(id);
        return next;
      });
      if (!late) setError(problem);
    };
  });

  const { enteredLines, invalidEntries } = useMemo(() => {
    const entered: { item: BalanceRow; variantId: Id<"productVariants">; quantity: number }[] = [];
    const invalid: { item: BalanceRow; raw: string; error: string; itemIndex: number }[] = [];
    for (let i = 0; i < countableItems.length; i++) {
      const item = countableItems[i];
      const raw = counts[item.variantId];
      if (!raw || !raw.trim()) continue;
      const parsed = parseWholeQuantity(raw, { allowZero: true, label: "Counted quantity" });
      if (parsed.ok && parsed.value !== undefined) {
        entered.push({ item, variantId: item.variantId, quantity: parsed.value });
      } else {
        invalid.push({
          item,
          raw,
          error: parsed.ok ? "Enter a valid whole number." : parsed.error,
          itemIndex: i,
        });
      }
    }
    return { enteredLines: entered, invalidEntries: invalid };
  }, [countableItems, counts]);

  // Include invalid/partial typed drafts so closing always confirms before discarding work
  const dirty = Object.values(counts).some((raw) => raw?.trim()) || reason.trim() !== "";
  const { requestClose } = useStockDirtyGuard(dirty, onClose, saving);

  // Only lines that may show their number are previewed: a preview reads the number on hand.
  const previewable = enteredLines.filter((entry) => mayShow(entry.variantId));
  const wantsPreview = step === "summary" && previewable.length > 0 && invalidEntries.length === 0;
  const previewArgs = { branchId, kind: "count" as const, lines: previewable.map(({ variantId, quantity }) => ({ variantId, quantity })) };
  const previewResult = useQueryStatus(api.commerce.stock.previewOperation, wantsPreview ? previewArgs : "skip");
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
    for (const entry of enteredLines) {
      if (pending || held.has(entry.variantId)) continue;
      const reviewed = reviewedByVariant[entry.variantId];
      const live = liveByVariant.get(entry.variantId);
      if (reviewed && live && live.revision !== reviewed.revision) {
        changed.push({ item: entry.item, reviewed, live });
      }
    }
    return changed;
  }, [enteredLines, pending, held, reviewedByVariant, liveByVariant, unanswered]);

  // Every tally is of what can be counted here: a line an open round holds is in none of them.
  const openEntered = enteredLines.filter((entry) => !held.has(entry.variantId));
  const allShown = openEntered.every((entry) => mayShow(entry.variantId));
  const varianceCount = previewable.filter((entry) => entry.quantity !== reviewedByVariant[entry.variantId].onHand).length;
  const requiresReason = reasonAsked || varianceCount > 0 || (staleEntries.length === 0 && Boolean(preview?.requiresReason));
  const only = openEntered.length === 1 ? { before: reviewedByVariant[openEntered[0].variantId].onHand, after: openEntered[0].quantity } : null;
  // With a line that shows nothing, the button says only how many: "Confirm" or "Set" would say whether it differs.
  const submitLabel = openEntered.length === 0 ? t("post")
    : !allShown ? (only ? t("post") : t("postCounts", { count: openEntered.length }))
    : only ? (varianceCount ? t("set", { before: formatNumber(only.before), after: formatNumber(only.after) }) : t("confirm", { quantity: formatNumber(only.after) }))
    : varianceCount ? t("postMany", { count: openEntered.length, changed: varianceCount }) : t("confirmMany", { count: openEntered.length });
  const openItems = countableItems.filter((item) => !held.has(item.variantId));
  const skippedCount = openItems.filter((item) => counts[item.variantId] === null).length;
  const unvisitedCount = Math.max(
    0,
    openItems.length - openEntered.length - invalidEntries.filter((entry) => !held.has(entry.item.variantId)).length - skippedCount,
  );

  function toggleBlind() {
    setBlindCount((curr) => {
      const next = !curr;
      writeBlindCountPref(next, staffKey);
      return next;
    });
  }

  function revealCurrent() {
    if (currentItem) setSeen((current) => new Set(current).add(currentItem.variantId));
  }

  /** The summary's Post button sits where Summary was: the second tap of a double tap must not post. */
  function showSummary() {
    secondTap.arm();
    setStep("summary");
  }

  function validateCurrentDraft(): boolean {
    if (!currentItem) return true;
    const raw = counts[currentItem.variantId] ?? "";
    if (raw.trim() === "") return true;
    const parsed = parseWholeQuantity(raw, { allowZero: true, label: "Counted quantity" });
    if (!parsed.ok) {
      setError(parsed.error);
      inputRef.current?.focus();
      return false;
    }
    return true;
  }

  function openSummary() {
    dropScan();
    setError("");
    if (!validateCurrentDraft()) return;
    revealCurrent();
    showSummary();
  }

  function advanceNext() {
    dropScan();
    setError("");
    if (!currentItem) return;
    if (!validateCurrentDraft()) return;
    revealCurrent();
    if (index + 1 < countableItems.length) {
      goTo(index + 1);
    } else {
      showSummary();
    }
  }

  function skipCurrent() {
    dropScan();
    setError("");
    if (!currentItem) return;
    setCounts((prev) => ({ ...prev, [currentItem.variantId]: null }));
    if (index + 1 < countableItems.length) {
      goTo(index + 1);
    } else {
      showSummary();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      advanceNext();
    }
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

  function askForReason() {
    setError(t("reasonNeeded"));
    document.getElementById("count-mode-reason")?.focus();
  }

  async function handlePost(event: FormEvent) {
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
    if (invalidEntries.length > 0) {
      setError("Fix or clear the invalid entries listed above before posting.");
      return;
    }
    if (enteredLines.length === 0) {
      setError("Count at least one item before posting.");
      return;
    }
    if (pending) return;
    // A round holds a typed line: said here, before anything reads or asks about its number.
    const inOpenCount = enteredLines.filter((entry) => held.has(entry.variantId)).map((entry) => entry.item);
    if (round && inOpenCount.length > 0) {
      setError(heldLinesError(t("inRound", { scope: round.scopeLabel }), inOpenCount));
      return;
    }
    if (previewError) {
      setError(parseStockError(previewError, "Cannot preview this stock count.").message);
      return;
    }
    if (staleEntries.length > 0) {
      setError(t("stale"));
      return;
    }
    if (!unknown && requiresReason && !reason.trim()) {
      askForReason();
      return;
    }

    setSaving(true);
    try {
      // A quick tap posts before the live preview lands: read it once and carry on.
      const current = unknown
        ? countAsReviewed(enteredLines.map(({ variantId, quantity }) => ({ variantId, quantity })), reviewedByVariant)
        : preview ?? await readPreview(previewArgs);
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

  if (openedItems.length === 0) {
    return null;
  }

  const currentVal = currentItem ? (counts[currentItem.variantId] ?? "") : "";
  const currentParsed = currentVal.trim() ? parseWholeQuantity(currentVal, { allowZero: true }) : null;
  const currentReviewed = currentItem ? (reviewedByVariant[currentItem.variantId] ?? { revision: currentItem.revision, onHand: currentItem.onHand }) : null;
  const showExpectedForCurrent = currentItem !== undefined && mayShow(currentItem.variantId)
    && (!blindCount || (seen.has(currentItem.variantId) && currentParsed?.ok && currentParsed.value !== undefined));
  const currentDelta = showExpectedForCurrent && currentReviewed && currentParsed?.ok && currentParsed.value !== undefined
    ? currentParsed.value - currentReviewed.onHand : null;
  const blank = countableItems.filter((item) => !held.has(item.variantId) && !enteredLines.some((entry) => entry.variantId === item.variantId));
  // Said above the button until it is known whether the post that got no answer went through.
  const warning = inDoubt && !saving ? t(unanswered ? "unanswered" : "inDoubt") : null;
  const moreWaiting = rest.length > 0 || hasMore ? (
    <p role="status" className="text-center text-xs text-muted-foreground">{t("moreWaiting", { count: countableItems.length })}</p>
  ) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        showCloseButton={false}
        // In the tap that opened it, or a phone's keyboard stays down.
        onOpenAutoFocus={(event) => {
          if (!inputRef.current) return;
          event.preventDefault();
          inputRef.current.focus();
        }}
        className="fixed inset-0 top-0 left-0 z-50 flex h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-background p-0 text-foreground shadow-none max-md:inset-0 max-md:top-0 max-md:h-dvh max-md:max-h-dvh max-md:rounded-none max-md:pb-0"
      >
        {scan.marker}
        <DialogDescription className="sr-only">
          Count one item at a time and review variances before posting one stock count operation.
        </DialogDescription>
        <p className="sr-only" aria-live="polite">{said}</p>
        <header className="flex items-center justify-between gap-2 border-b border-border px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
          <div className="min-w-0">
            <DialogTitle className="truncate font-serif text-base font-semibold">
              {step === "counting" && currentItem ? `Count mode · ${index + 1} of ${countableItems.length}` : "Count summary"}
            </DialogTitle>
            <p className="truncate text-xs text-muted-foreground">
              {branchName}
              {scopeLabel ? ` · ${scopeLabel}` : ""}
              {batchInfo && batchInfo.totalBatches > 1
                ? ` · Batch ${batchInfo.batchNumber}/${batchInfo.totalBatches}`
                : ""}
              {" · "}
              {openEntered.length} counted
              {skippedCount > 0 ? ` · ${skippedCount} skipped` : ""}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {step === "counting" ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-11 px-2.5 text-xs"
                aria-pressed={blindCount}
                onClick={toggleBlind}
              >
                {blindCount ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
                {t("blind")}
              </Button>
            ) : null}
            {step === "counting" && (enteredLines.length > 0 || invalidEntries.length > 0) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 px-3 text-xs"
                onClick={openSummary}
              >
                Review ({openEntered.length})
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Exit count mode"
              className="size-11"
              onClick={requestClose}
            >
              <X aria-hidden className="size-5" />
            </Button>
          </div>
        </header>

        <div className="h-1 w-full shrink-0 bg-muted">
          <div
            className="h-full bg-foreground transition-all"
            style={{
              width: `${step === "summary" ? 100 : Math.round(((index + 1) / Math.max(1, countableItems.length)) * 100)}%`,
            }}
          />
        </div>

        {step === "counting" && currentItem && currentReviewed ? (
          <div className="flex min-h-0 flex-1 flex-col justify-between overflow-y-auto px-5 py-6">
            <div className="mx-auto grid w-full max-w-md gap-5">
              {round ? <OpenCountCallout round={round} items={inRound} /> : null}
              {unknown ? <OpenCountUnchecked /> : null}
              {moreWaiting}
              <div className="grid gap-1 text-center">
                <p className="wrap-anywhere text-xl font-semibold text-foreground">{currentItem.productName}</p>
                <p className="wrap-anywhere text-sm text-muted-foreground">
                  {currentItem.label}
                  {currentItem.sku ? ` · ${currentItem.sku}` : ""}
                </p>
                <div className="mt-1 flex flex-wrap justify-center gap-1.5">
                  {currentItem.needsRecount ? <StatusBadge tone="warning" label="Needs recount" /> : null}
                  {!currentItem.hasBalance ? <StatusBadge tone="neutral" label="Never stocked" /> : null}
                </div>
              </div>

              {/* The same nodes hidden or shown: a box that changes shape as the field is left loses the focus. */}
              <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-center">
                <p className="text-sm text-muted-foreground">
                  <span>{showExpectedForCurrent ? "Expected on shelf: " : blindCount ? t("blind") : "\u00a0"}</span>
                  <strong className="font-mono text-base font-semibold tabular-nums text-foreground">
                    {showExpectedForCurrent ? currentReviewed.onHand : "\u00a0"}
                  </strong>
                </p>
              </div>

              <div className="grid gap-2">
                <Label htmlFor="count-mode-input" className="text-center text-sm font-medium">
                  Shelf count<span className="sr-only">: {currentItem.productName} · {currentItem.label}</span>
                </Label>
                <div className="flex items-center gap-2">
                <Input
                  ref={inputRef}
                  id="count-mode-input"
                  data-scan-key={currentItem.variantId}
                  data-scan-name={`${currentItem.productName} · ${currentItem.label}`}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  value={currentVal}
                  aria-invalid={error ? true : undefined}
                  onKeyDown={handleKeyDown}
                  onBlur={() => { if (!scanLeaving.current) revealCurrent(); }}
                  onFocus={() => lookups.cancel()}
                  onChange={(event) => {
                    dropScan();
                    const val = event.target.value;
                    setCounts((prev) => ({ ...prev, [currentItem.variantId]: val }));
                    setSeen((current) => {
                      const next = new Set(current);
                      next.delete(currentItem.variantId);
                      return next;
                    });
                    setError("");
                    renew();
                  }}
                  placeholder="0"
                  className="min-h-14 min-w-0 text-center font-mono text-2xl font-semibold tabular-nums"
                />
                {/* Pressing it keeps the field focused until the camera opens. */}
                <span className="contents" onMouseDown={(event) => event.preventDefault()}>
                  <ScanButton className="size-14" onCode={(code) => void scanned(code)} onOpenChange={(open) => { scanLeaving.current = open; }} />
                </span>
                </div>
                {found ? (
                  <div role="status" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm" data-testid="count-mode-scan">
                    {found.matches === "failed" ? <p className="text-destructive">{tScan("lookupFailed")}</p>
                      : found.matches.length === 0 ? <NoBarcodeMatch branchId={branchId} code={found.code} doubt={found.doubt} onAdded={() => void scanned(found.code)} />
                      : found.matches.length === 1 ? <p className="wrap-anywhere">{tFind("notInCount", { product: `${found.matches[0].productName} · ${found.matches[0].label}` })}</p>
                      : (
                        <>
                          <p className="font-medium">{tFind("choose", { count: found.matches.length })}</p>
                          {found.matches.map((match) => (
                            <Button key={match.variantId} type="button" variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-start" onClick={() => showScanned(match)}>
                              {match.productName} · {match.label}
                            </Button>
                          ))}
                        </>
                      )}
                  </div>
                ) : null}
                {error ? (
                  <p role="alert" className="text-center text-sm font-medium text-destructive">
                    {error}
                  </p>
                ) : (
                  <div className={cn("flex items-center justify-center gap-2 pt-1", currentDelta === null && "invisible")}>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {currentDelta === null ? "—" : `${currentReviewed.onHand} → ${currentReviewed.onHand + currentDelta}`}
                    </span>
                    <StatusBadge
                      tone={!currentDelta ? "success" : currentDelta < 0 ? "danger" : "info"}
                      label={currentDelta === null ? "—" : currentDelta === 0 ? "Matches" : formatSignedDelta(currentDelta)}
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="mx-auto grid w-full max-w-md grid-cols-3 gap-2 pt-6 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
              <Button
                type="button"
                variant="outline"
                className="min-h-12"
                disabled={index === 0}
                onClick={() => {
                  dropScan();
                  setError("");
                  goTo(index - 1);
                }}
              >
                <ArrowLeft aria-hidden className="size-4" />
                Back
              </Button>
              {/* Skip and Next keep the field focused: the phone keyboard stays up, and the expected number doesn't flash by. */}
              <Button type="button" variant="ghost" className="min-h-12" onMouseDown={(event) => event.preventDefault()} onClick={skipCurrent}>
                <SkipForward aria-hidden className="size-4" />
                Skip
              </Button>
              <Button type="button" className="min-h-12" onMouseDown={(event) => event.preventDefault()} onClick={advanceNext}>
                {index + 1 < countableItems.length ? (
                  <>
                    Next
                    <ArrowRight aria-hidden className="size-4" />
                  </>
                ) : (
                  <>
                    Summary
                    <Check aria-hidden className="size-4" />
                  </>
                )}
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handlePost} noValidate className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
              <div className="mx-auto grid w-full max-w-lg gap-4">
                {round ? <OpenCountCallout round={round} items={inRound} /> : null}
                {unknown ? <OpenCountUnchecked /> : null}
                {moreWaiting}
                <p className="text-xs text-muted-foreground">
                  {openEntered.length} counted · {skippedCount} skipped
                  {unvisitedCount > 0 ? ` · ${unvisitedCount} not visited` : ""}
                  {invalidEntries.length > 0 ? ` · ${invalidEntries.length} invalid` : ""}
                </p>

                {invalidEntries.length > 0 ? (
                  <Callout tone="danger" role="alert" title="Invalid entries need attention">
                    <ul className="mt-1 grid gap-1.5 text-xs">
                      {invalidEntries.map((entry) => (
                        <li key={entry.item.variantId} className="flex items-center justify-between gap-2">
                          <span>
                            <strong>{entry.item.productName}</strong> (“{entry.raw}”): {entry.error}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              goTo(entry.itemIndex);
                              setStep("counting");
                            }}
                          >
                            Fix
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </Callout>
                ) : null}

                {staleEntries.length > 0 ? (
                  <StockStaleBanner
                    title="Stock balance changed while counting"
                    description={`${staleEntries.map((entry) => mayShow(entry.item.variantId)
                      ? `${entry.item.productName} (${entry.reviewed.onHand} → ${entry.live.onHand})`
                      : `${entry.item.productName} (balance updated)`).join(", ")}.`}
                    actionLabel={
                      staleEntries.length > 1 ? `Use new balances (${staleEntries.length})`
                        : mayShow(staleEntries[0].item.variantId) ? `Use new balance (${staleEntries[0].live.onHand})` : "Use updated balance"
                    }
                    onReview={acceptUpdatedBalances}
                  />
                ) : null}

                {previewError && !unanswered ? (
                  <Callout tone="warning" role="alert" title="Cannot preview stock count">
                    {parseStockError(previewError, "Check the entered quantities and try again.").message}
                  </Callout>
                ) : null}

                {enteredLines.length === 0 ? (
                  <Callout tone="info" title="No items counted yet">
                    Go back and enter at least one shelf count to post.
                  </Callout>
                ) : (
                  <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {enteredLines.map((entry) => {
                      const reviewed = reviewedByVariant[entry.variantId] ?? {
                        revision: entry.item.revision,
                        onHand: entry.item.onHand,
                      };
                      const delta = mayShow(entry.variantId) ? entry.quantity - reviewed.onHand : null;
                      const itemIdx = countableItems.findIndex((c) => c.variantId === entry.variantId);
                      return (
                        <li key={entry.variantId} className="flex items-center justify-between gap-3 px-3.5 py-3">
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            onClick={() => {
                              if (itemIdx >= 0) {
                                goTo(itemIdx);
                                setStep("counting");
                              }
                            }}
                          >
                            <span className="block truncate text-sm font-medium text-foreground">
                              {entry.item.productName}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {entry.item.label}
                              {entry.item.sku ? ` · ${entry.item.sku}` : ""} · {delta === null ? entry.quantity : `${reviewed.onHand} → ${entry.quantity}`}
                            </span>
                          </button>
                          {delta === null ? null : (
                            <StatusBadge
                              tone={delta === 0 ? "success" : delta < 0 ? "danger" : "info"}
                              label={delta === 0 ? "Matches" : formatSignedDelta(delta)}
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {requiresReason ? (
                  <ReasonField
                    id="count-mode-reason"
                    label={t("reason")}
                    chipsLabel={t("reasonChips")}
                    value={reason}
                    onChange={(val) => {
                      setReason(val);
                      setError("");
                      renew();
                    }}
                    chips={COUNT_VARIANCE_CHIPS}
                    placeholder={t("reasonPlaceholder")}
                  />
                ) : null}
                {textScan ? (
                  <div role="status" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm">
                    <p className="[overflow-wrap:anywhere]">{tScan("intoText", { field: textScan.field })}</p>
                    <Button type="button" variant="outline" className="h-auto min-h-11 justify-self-start whitespace-normal" onClick={() => { textScan.undo(); setTextScan(null); }}>
                      {tScan("takeOut")}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="grid gap-2 border-t border-border px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {error ? (
                <p role="alert" className="text-sm font-medium text-destructive">
                  {error}
                </p>
              ) : null}
              {warning ? <div className="mx-auto w-full max-w-lg"><PostWarning>{warning}</PostWarning></div> : null}
              {enteredLines.length > 0 && (pending || blank.length > 0) ? (
                <p className="mx-auto w-full max-w-lg text-xs tabular-nums text-muted-foreground">
                  {pending ? t("checking") : t(blank.every((item) => item.needsRecount) ? "blankFlagged" : "blank", { count: blank.length })}
                </p>
              ) : null}
              <div className="mx-auto flex w-full max-w-lg items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 flex-1"
                  onClick={() => {
                    setError("");
                    setStep("counting");
                  }}
                >
                  <ArrowLeft aria-hidden className="size-4" />
                  Back to items
                </Button>
                <Button
                  type="submit"
                  className="h-auto min-h-11 flex-1 whitespace-normal"
                  disabled={saving || (!unanswered && (pending || enteredLines.length === 0 || invalidEntries.length > 0))}
                >
                  {saving ? <Spinner label="Posting" className="text-current" /> : null}
                  {submitLabel}
                </Button>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
