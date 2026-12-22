import { useConvex, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { COUNT_NOTE_MAX, type CountReason } from "convex/shared/commerce/stockCount";
import { useEffect, useState, type ButtonHTMLAttributes, type RefObject } from "react";
import { EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { inScope, linesWithoutReason, reasonEntries, reasonGroups, reasonGroupsFor, saveReasons, type ReasonScope } from "./count-bulk-reasons";
import { countError, type CountCopy } from "./count-errors";
import type { CountReviewLine } from "./count-review";
import { lineName } from "./CountRoundParts";
import { STOCK_PAGE_SIZE } from "./stock-format";
import { useOpeningGuard } from "./use-opening-guard";

type LineId = Id<"stockCountLines">;
/** More pages than any round has: a stop for a list that never says it is done. */
const PAGES_MAX = 400;
/** Names listed in the sheet for selected lines. */
const NAMES_SHOWN = 3;

/** One reason, as a round chip. */
export function ReasonChip({ t, reason, className, ...props }: { t: CountCopy; reason: CountReason } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const pressed = props["aria-pressed"];
  return (
    <button
      type="button"
      data-reason={reason}
      className={cn(
        "min-h-11 shrink-0 rounded-full border px-3 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 aria-disabled:opacity-60 lg:min-h-9",
        pressed ? "border-foreground bg-foreground text-background" : "border-border bg-background hover:bg-muted",
        className,
      )}
      {...props}
    >
      {t(`reasons.${reason}`)}
    </button>
  );
}

/**
 * One reason for many changed lines: the selected ones, or every line still without a reason, also those on pages
 * not loaded yet. A line another lead changed meanwhile is left as it is and said so.
 */
export function useBulkReasons({ branchId, sessionId, rows, totals, complete, selected, onSaved }: {
  branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; rows: CountReviewLine[];
  /** Changed lines of the whole round, by direction. */
  totals: { short: number; over: number };
  /** Every changed line is loaded. */
  complete: boolean;
  selected: CountReviewLine[];
  onSaved: (lineIds: LineId[]) => void;
}) {
  const convex = useConvex();
  const setCountReasons = useMutation(api.commerce.stockCount.setCountReasons);
  const [busy, setBusy] = useState(false);
  // `none`: no line was left for the reason, which only shows once the pages not loaded yet have been read.
  const [result, setResult] = useState<{ saved: number; refused: number; none?: boolean; error?: unknown } | null>(null);
  const lines = selected.length ? selected : linesWithoutReason(rows, complete);
  const known = selected.length > 0 || complete;
  // Lines still to load may go either way, so until then the reasons follow the round's totals.
  const groups = known ? reasonGroups(lines) : reasonGroupsFor(totals.short, totals.over);
  // Ticked lines that already have a reason get the new one, so a row says how many first. Without ticks only lines
  // that have none are written.
  const replaces = (scope: ReasonScope) => (busy ? 0 : selected.filter(inScope(scope)).filter((line) => line.reasonCode).length);

  async function everyLine() {
    const all = new Map<LineId, CountReviewLine>();
    let cursor: string | null = null;
    for (let page = 0; page < PAGES_MAX; page += 1) {
      const next: { page: CountReviewLine[]; isDone: boolean; continueCursor: string } = await convex.query(api.commerce.stockCount.countReviewLines, {
        branchId, sessionId, paginationOpts: { numItems: STOCK_PAGE_SIZE, cursor },
      });
      for (const line of next.page) all.set(line._id, line);
      if (next.isDone) break;
      cursor = next.continueCursor;
    }
    return [...all.values()];
  }

  /** True when every line got the reason, or was left out because it changed. */
  async function apply(scope: ReasonScope, reason: CountReason, note?: string) {
    if (busy) return false;
    setBusy(true);
    setResult(null);
    try {
      const target = known ? lines : linesWithoutReason(await everyLine(), true);
      const wanted = target.filter(inScope(scope));
      if (!wanted.length) {
        setResult({ saved: 0, refused: 0, none: true });
        return true;
      }
      const done = await saveReasons(
        reasonEntries(wanted, reason, note),
        (entries) => setCountReasons({ branchId, sessionId, entries }),
      );
      setResult({ saved: done.saved.length, refused: done.refused.length, error: done.error });
      onSaved(done.saved);
      return done.error === undefined;
    } catch (error) {
      setResult({ saved: 0, refused: 0, error });
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { lines, groups, known, replaces, busy, result, apply };
}

export type BulkReasons = ReturnType<typeof useBulkReasons>;

/** The reasons, each saying which lines it goes to. One tap saves; Other asks for its note first. Nothing is chosen for the lead. */
export function BulkReasonChoices({ t, bulk, onDone, ignore }: {
  t: CountCopy; bulk: BulkReasons; onDone?: () => void;
  /** Asked on a tap on a reason; `true` drops it. */
  ignore?: () => boolean;
}) {
  const [other, setOther] = useState<ReasonScope | null>(null);
  const [note, setNote] = useState("");
  const [noteMissing, setNoteMissing] = useState(false);
  const { groups } = bulk;
  // How many lines a row goes to is said only once every one of them is on screen.
  const labelOf = (scope: ReasonScope, count: number) => {
    if (!bulk.known) return scope === "all" ? t("filters.all") : t(`review.${scope}`);
    return scope === "all" ? t("review.bulkAll", { count: String(count) }) : `${t(`review.${scope}`)} · ${count}`;
  };
  const noteGroup = groups.find((group) => group.scope === other && group.reasons.includes("other"));

  async function pick(scope: ReasonScope, reason: CountReason, withNote?: string) {
    if (!await bulk.apply(scope, reason, withNote)) return;
    setOther(null);
    setNote("");
    onDone?.();
  }

  return (
    <div className="grid gap-3" aria-busy={bulk.busy}>
      {groups.map((group) => {
        const label = labelOf(group.scope, group.count);
        const replaced = bulk.replaces(group.scope);
        return (
          <div key={group.scope} className="grid gap-1.5" role="group" aria-label={label}>
            {/* One row for every line needs no name of its own: the title says how many. */}
            {groups.length > 1 ? <span aria-hidden className="text-xs text-muted-foreground">{label}</span> : null}
            {replaced ? <p className="text-xs font-medium text-amber-700 dark:text-amber-300">{t("review.bulkReplaces", { count: replaced, total: group.count })}</p> : null}
            <div className="flex flex-wrap gap-1.5">
              {group.reasons.map((reason) => (
                <ReasonChip
                  key={reason} t={t} reason={reason} aria-disabled={bulk.busy}
                  aria-expanded={reason === "other" ? noteGroup === group : undefined}
                  onClick={() => {
                    if (bulk.busy || ignore?.()) return;
                    if (reason === "other") { setOther(other === group.scope ? null : group.scope); setNoteMissing(false); }
                    else void pick(group.scope, reason);
                  }}
                />
              ))}
            </div>
            {noteGroup === group ? (
              <form
                data-enter-submits
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => { event.preventDefault(); if (note.trim()) void pick(group.scope, "other", note.trim()); else setNoteMissing(true); }}
              >
                <Input
                  autoFocus value={note} maxLength={COUNT_NOTE_MAX} aria-label={t("review.noteLabel", { name: label })} placeholder={t("review.notePlaceholder")}
                  aria-invalid={noteMissing ? true : undefined}
                  onChange={(event) => { setNote(event.target.value); setNoteMissing(false); }}
                  className="min-h-11 min-w-0 flex-1 basis-40 text-sm lg:min-h-9"
                />
                <Button type="submit" size="sm" variant="outline" className="min-h-11 lg:min-h-9" disabled={bulk.busy}>{t("review.saveNote")}</Button>
                {noteMissing ? <p role="alert" className="basis-full text-xs text-destructive">{t("errors.noteRequired")}</p> : null}
              </form>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

const titleOf = (t: CountCopy, selected: number, missing: number) =>
  selected ? t("review.bulkSelected", { count: selected }) : t("review.bulkMissing", { count: missing });

/** Above the changed lines while some need a reason: one reason for all of them, or for the selected ones. */
export function BulkReasonCard({ t, bulk, selected, missing }: { t: CountCopy; bulk: BulkReasons; selected: number; missing: number }) {
  return (
    <Card className="grid gap-3 p-3 sm:p-4" data-testid="count-bulk-reasons">
      <h4 className="text-sm font-medium">{titleOf(t, selected, missing)}</h4>
      <BulkReasonChoices key={selected ? "selected" : "missing"} t={t} bulk={bulk} />
    </Card>
  );
}

/** The same choice for selected lines, opened from the bar at the foot of a long list. */
export function BulkReasonSheet({ t, bulk, onClose, onCloseAutoFocus }: {
  t: CountCopy; bulk: BulkReasons; onClose: () => void; onCloseAutoFocus: (event: Event) => void;
}) {
  // What was selected when it opened: saved lines are unticked before the sheet has gone.
  const [names] = useState(() => bulk.lines.slice(0, NAMES_SHOWN).map((line) => lineName(t, line)).join(", ") + (bulk.lines.length > NAMES_SHOWN ? " …" : ""));
  const [count] = useState(bulk.lines.length);
  // One tap on a reason saves it: the second half of a double tap on the button that opened this picks none.
  const justOpened = useOpeningGuard(true);
  return (
    <EditorSheet
      open onClose={() => { if (!bulk.busy) onClose(); }} onCloseAutoFocus={onCloseAutoFocus}
      header={<><SheetTitle>{titleOf(t, count, 0)}</SheetTitle><SheetDescription className="[overflow-wrap:anywhere]">{names}</SheetDescription></>}
    >
      <div className="grid content-start gap-3 px-5 py-4 sm:px-6" data-testid="count-bulk-sheet">
        <BulkReasonChoices t={t} bulk={bulk} onDone={onClose} ignore={justOpened} />
        {bulk.result?.error === undefined ? null : <p role="alert" className="text-sm text-destructive">{countError(t, bulk.result.error).text}</p>}
      </div>
    </EditorSheet>
  );
}

/** What the last reason did. Takes the focus when the button that did it has gone. */
export function BulkReasonResult({ t, bulk, focusRef }: { t: CountCopy; bulk: BulkReasons; focusRef: RefObject<HTMLParagraphElement | null> }) {
  const { result, busy } = bulk;
  useEffect(() => {
    if (result && (!document.activeElement || document.activeElement === document.body)) focusRef.current?.focus({ preventScroll: true });
  }, [result, focusRef]);
  return (
    <p ref={focusRef} tabIndex={-1} role="status" className={cn("text-sm outline-none", !result && !busy && "sr-only")} data-testid="count-bulk-result">
      {busy ? <span className="text-muted-foreground">{t("save.saving")}</span> : null}
      {result?.saved ? <span>{t("review.bulkSaved", { count: result.saved })} </span> : null}
      {result?.none ? <span>{t("review.bulkNone")}</span> : null}
      {result?.refused ? <span className="text-destructive">{t("review.bulkRefused", { count: result.refused })} </span> : null}
      {result?.error === undefined ? null : <span className="text-destructive">{countError(t, result.error).text}</span>}
    </p>
  );
}
