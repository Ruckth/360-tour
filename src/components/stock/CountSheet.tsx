import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ArrowLeft, ChevronRight, ScanLine } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { MoreMenu } from "@/components/ui/more-menu";
import { Toast, useToast } from "@/components/ui/toast";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useNow } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffDateTime, staffTime } from "@/shared/format/dates";
import {
  COUNT_STATE_TONE, countScopeText, groupCountItems, isNewStockPending, lineTakesCount, newStockText, sheetSystemNumber,
  type CountHeader, type CountItem, type CountLine,
} from "./count-display";
import { countError, type CountCopy } from "./count-errors";
import { clearOutbox, loadOutbox, useKeptCounts, type OutboxEntry } from "./count-outbox";
import { countPageFor } from "./count-review";
import { CountHistoryView, CountWaitingView } from "./CountHistoryView";
import { CountLotsScreen } from "./CountLotsScreen";
import { CountReviewView } from "./CountReviewView";
import { RoundHeading, roundSubtitle } from "./CountRoundParts";
import { CancelCountSheet, ConflictCard, CountEntry, SaveStatusLine } from "./CountSheetParts";
import { SendForReviewSheet } from "./SendForReviewSheet";
import { STOCK_PAGE_SIZE } from "./stock-format";
import { useCountAutosave, type CountAutosave } from "./use-count-autosave";

type Filter = "all" | "pending" | "counted" | "different" | "recount";
type Variant = Id<"productVariants">;
/** What a scanned or typed code found, other than a line of the sheet. */
type FindResult =
  | { kind: "none" }
  | { kind: "error"; text: string }
  | { kind: "notInCount"; variantId: Variant; label: string }
  | { kind: "noLots"; variantId: Variant; label: string; text: string }
  | { kind: "choose"; options: { variantId: Variant; label: string }[] };

/**
 * Stock › Counts › one round. On a phone this is the count sheet. Once sent, a lead gets the review (and can
 * still open the sheet to count a recount or new stock), a counter waits with their own counts, and a posted
 * or cancelled round shows its history.
 */
export function CountSheet({ sessionId: rawId }: { sessionId: string }) {
  const t = useTranslations("Commerce.stock.count") as unknown as CountCopy;
  const { current: branch } = useAdminBranch();
  const sessionId = rawId as Id<"stockCountSessions">;
  const header = useQueryStatus(api.commerce.stockCount.countSession, branch ? { branchId: branch.id, sessionId } : "skip");
  // A lead counting from the review: which round's sheet they opened.
  const [counting, setCounting] = useState<string | null>(null);
  const staff = useStaffAccess().email;
  // Counts this phone hasn't saved, or that the round didn't take, keep the sheet on screen after the round is sent.
  // Until the sheet has said how many, the counts this phone kept from before a reload do.
  const [held, setHeld] = useState<number | null>(null);
  const [kept] = useState(() => loadOutbox(sessionId, staff).length);
  // A lead back on the review with counts still on this phone: they send only from the sheet.
  const keptNow = useKeptCounts(sessionId, staff);
  const state = header.data?.state;
  const closed = state === "posting" || state === "posted" || state === "cancelled";
  // Counts kept on this phone that the round closed without, read before they are cleared below and said once, until
  // OK. A sheet still on screen (a round posting) shows its own.
  const [dropped, setDropped] = useState<number | null>(null);
  if (closed && dropped === null) setDropped(state === "posting" && (held ?? 0) > 0 ? 0 : linesNotTaken(loadOutbox(sessionId, staff)));
  // A round that takes no more counts: nothing kept on this phone is replayed into it after a reload.
  useEffect(() => { if (closed) clearOutbox(sessionId, staff); }, [closed, sessionId, staff]);
  if (!branch) return null;
  if (header.status === "pending") return <SkeletonRows label={t("sheet.loading")} rows={4} />;
  if (header.status === "error" || !header.data) {
    return (
      <div className="grid gap-3">
        <Callout tone="warning" role="alert">{t("sheet.notFound", { branch: branch.name })}</Callout>
        <ButtonLink href="/admin/stock/counts" variant="outline" className="min-h-11 justify-self-start">{t("send.backToCounts")}</ButtonLink>
      </div>
    );
  }
  // A different staff member on this phone gets their own sheet, with their own kept counts.
  const key = `${branch.id}:${sessionId}:${staff ?? ""}`;
  const round = { t, branchId: branch.id, branchName: branch.name, header: header.data };
  const page = countPageFor(header.data);
  const sheetOpen = counting === key && (header.data.state === "review" || header.data.state === "recount");
  const holding = held ?? (closed ? 0 : kept);
  const reviewing = page === "review" && !sheetOpen && holding === 0;
  const view = reviewing ? <CountReviewView key={key} {...round} onCount={() => setCounting(key)} />
    : page === "history" ? <CountHistoryView key={key} {...round} />
    : page === "waiting" && holding === 0 ? <CountWaitingView key={key} {...round} />
    : <CountRound key={key} {...round} onReview={page === "review" ? () => setCounting(null) : undefined} onHeld={setHeld} />;
  return (
    <>
      {reviewing && !closed && keptNow > 0 ? (
        <Callout
          tone="warning" role="status" className="mb-3"
          action={<Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setCounting(key)}>{t("offline.openSheet")}</Button>}
        >
          {t("offline.keptOnPhone", { count: keptNow })}
        </Callout>
      ) : null}
      {dropped ? (
        <Callout
          tone="danger" role="alert" className="mb-3"
          action={<Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setDropped(0)}>{t("save.notTakenOk")}</Button>}
        >
          {t("save.notTaken", { count: dropped, reason: notTakenReason(header.data) })}
        </Callout>
      ) : null}
      {view}
      {/* Mounted while the round posts, so the result is announced when the page under it changes. */}
      <p className="sr-only" role="status" data-testid="count-announce">{header.data.state === "posted" ? t("posted.title") : ""}</p>
    </>
  );
}

/**
 * Rows the sheet has seen, in the order they arrived. A line that leaves the current filter (counted
 * while "Not counted" is on) stays on screen until the filter changes, so a row never jumps away
 * under the counter's thumb.
 */
/* eslint-disable react-hooks/refs -- an append-only cache of rows already shown; the same results always give the same list, and a state copy would re-render on every page */
function useStickyLines(results: CountLine[], key: string) {
  const store = useRef({ key, order: [] as Id<"stockCountLines">[], rows: new Map<Id<"stockCountLines">, CountLine>() });
  if (store.current.key !== key) store.current = { key, order: [], rows: new Map() };
  for (const line of results) {
    if (!store.current.rows.has(line._id)) store.current.order.push(line._id);
    store.current.rows.set(line._id, line);
  }
  return store.current.order.map((id) => store.current.rows.get(id)!);
}
/* eslint-enable react-hooks/refs */

function CountRound({ t, branchId, branchName, header, onReview, onHeld }: {
  t: CountCopy; branchId: Id<"branches">; branchName: string; header: CountHeader;
  /** A lead counting from the review goes back to it. */
  onReview?: () => void;
  /** Hears how many counts keep this sheet on screen: not saved yet, or not taken once the round was sent. */
  onHeld?: (count: number) => void;
}) {
  const sessionId = header._id;
  const toast = useToast();
  const autosave = useCountAutosave({ branchId, sessionId, onDelivered: (count, back) => toast.show(t(back ? "offline.sent" : "offline.sentKept", { count })) });
  const offline = !autosave.online;
  const editable = header.permissions.canCount;
  // Counts the server didn't take (a line or the round stopped taking counts, or the counter can't count here):
  // kept in view until the person has seen why, with OK.
  const [seen, setSeen] = useState(false);
  const notTaken = autosave.status.refused;
  const held = seen ? 0 : autosave.status.unsaved + notTaken;
  // Until the lock answers, the sheet doesn't know what the phone kept (CountSheet goes by storage meanwhile).
  const lockPending = autosave.lock === "pending";
  useEffect(() => { if (!lockPending) onHeld?.(held); }, [onHeld, held, lockPending]);
  useEffect(() => () => onHeld?.(0), [onHeld]);
  const now = useNow();
  const recount = header.state === "recount";
  // Unset: a recount opens on the lines sent back, any other round on all lines.
  const [chosen, setFilter] = useState<Filter | null>(null);
  const filter: Filter = chosen === null || (chosen === "recount" && !recount) ? (recount ? "recount" : "all") : chosen;
  const [search, setSearch] = useState("");
  const [lotsOpen, setLotsOpen] = useState<{ variantId: Id<"productVariants">; label: string; foundFirst?: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [find, setFind] = useState<{ code: string; result: FindResult } | null>(null);
  // A scanned item, pinned above the list with all its lines, wherever it sits in the sheet.
  const [pinned, setPinned] = useState<Variant | null>(null);
  const canEdit = (line: CountLine) => lineTakesCount(header, line);
  const blind = header.blind;
  const status = filter === "recount" ? "recount" as const : filter === "pending" ? "pending" as const : filter === "counted" || filter === "different" ? "counted" as const : undefined;
  const lines = usePaginatedQuery(
    api.commerce.stockCount.countLines,
    header.state === "preparing" ? "skip" : { branchId, sessionId, ...(status ? { status } : {}) },
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const itemLines = (variantId: Variant | null | undefined) => variantId ? { branchId, sessionId, variantId } : "skip" as const;
  const pinnedLines = useQuery(api.commerce.stockCount.countItemLines, itemLines(pinned));
  // The lot screen counts from every line of its item, not only the rows the filter loaded.
  const lotLines = useQuery(api.commerce.stockCount.countItemLines, itemLines(lotsOpen?.variantId));
  // Leaving asks first (in-app links, Back, reload, closing the tab) while a conflict card is open, and while
  // a count waits online: its answer may be a card or a refusal the counter has to see, and a failed save
  // is a server error. Offline, counts kept on the phone survive leaving and send when this count is open
  // again, so it asks only if the phone couldn't keep them (storage refused them).
  useUnsavedGuard(autosave.conflicts.length > 0 || (autosave.status.pending > 0 && (autosave.online || !autosave.durable)));
  const sticky = useStickyLines(lines.results, `${status ?? "all"}`);
  // A recount opens on the lines this person may count; lines sent back to another counter stay off it.
  const mineOnly = filter === "recount";
  const rows = mineOnly ? sticky.filter((line) => line.canCount !== false) : sticky;
  const othersHidden = mineOnly && rows.length < sticky.length;
  const nothingForYou = othersHidden && rows.length === 0 && lines.status === "Exhausted";
  const pinnedItem = pinnedLines?.length ? groupCountItems(pinnedLines)[0] : undefined;
  const items = groupCountItems(filter === "different" && !blind ? rows.filter((line) => line.changed) : rows)
    .filter((item) => item.variantId !== pinnedItem?.variantId);
  const query = search.trim().toLowerCase();
  const shown = query ? items.filter((item) => item.lines.some((line) => [line.label, line.sku, line.barcode].some((text) => text?.toLowerCase().includes(query)))) : items;
  const labelOf = (lineId: Id<"stockCountLines">) => [...sticky, ...(pinnedLines ?? [])].find((line) => line._id === lineId)?.label ?? t("conflict.thisItem");

  if (header.state === "preparing") return <Preparing t={t} branchId={branchId} header={header} />;
  // One sheet per round and staff member on this phone keeps and sends counts.
  if (autosave.lock === "elsewhere") {
    return (
      <div className="grid gap-4" data-testid="count-elsewhere">
        <RoundHeading
          t={t} title={recount ? t("sheet.recountTitle", { branch: branchName }) : t("sheet.title", { branch: branchName })}
          subtitle={roundSubtitle(t, header)} state={header.state}
        />
        {onReview ? <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={onReview}>{t("review.backToReview")}</Button> : null}
        <Callout
          tone="warning" role="status"
          action={<Button type="button" size="sm" variant="outline" className="min-h-11" onClick={autosave.takeOver}>{t("lock.useHere")}</Button>}
        >
          {t("lock.elsewhere")}
        </Callout>
      </div>
    );
  }

  const { totals } = header;
  const percent = totals.lines ? Math.floor((totals.counted / totals.lines) * 100) : 0;
  const readOnlyNote = readOnlyText(t, header);
  const chips: { value: Filter; label: string }[] = [
    ...(recount ? [{ value: "recount" as const, label: t("states.recount") }] : []),
    { value: "pending", label: t("filters.pending", { count: Math.max(0, totals.lines - totals.counted) }) },
    { value: "counted", label: t("filters.counted", { count: totals.counted }) },
    ...(!blind && totals.changed !== undefined ? [{ value: "different" as const, label: t("filters.different", { count: totals.changed }) }] : []),
    { value: "all", label: t("filters.all") },
  ];

  function openItem(item: CountItem) {
    setLotsOpen({ variantId: item.variantId, label: item.label });
  }

  /** Done · next item: the next item not counted yet, wrapping round. */
  function nextItem(current: Id<"productVariants">) {
    void autosave.flush();
    setLotsOpen(null);
    const from = items.findIndex((item) => item.variantId === current);
    const order = [...items.slice(from + 1), ...items.slice(0, Math.max(0, from))];
    const next = order.find((item) => item.lines.some((line) => canEdit(line) && !autosave.hasCount(line) && !autosave.draftOf(line._id)));
    if (!next) return;
    if (next.lots) setLotsOpen({ variantId: next.variantId, label: next.label });
    else requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-variant="${next.variantId}"] input[data-count-entry]`)?.focus());
  }

  return (
    <div className="grid gap-4" data-testid="count-sheet">
      <div className="flex items-start gap-2">
        <ButtonLink href="/admin/stock/counts" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={t("send.backToCounts")}>
          <ArrowLeft aria-hidden className="size-5" />
        </ButtonLink>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 className="font-serif text-xl font-semibold text-foreground [overflow-wrap:anywhere]">
            {recount ? t("sheet.recountTitle", { branch: branchName }) : t("sheet.title", { branch: branchName })}
          </h2>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {countScopeText(t, header)} · {blind ? t("blind") : t("blindOff")}
            {header.partial ? ` · ${t("partial")}` : ""}
          </p>
        </div>
        <StatusBadge tone={COUNT_STATE_TONE[header.state]} label={t(`states.${header.state}`)} className="mt-2.5" />
        <MoreMenu
          className="size-11"
          label={t("sheet.more")}
          items={[{ label: t("cancel.open"), onSelect: () => setCancelling(true), destructive: true, hidden: !header.permissions.canCancel }]}
        />
      </div>

      {offline && (editable || autosave.status.pending > 0) ? (
        // Not a live region: the save status line already announces how many wait.
        <Callout tone="warning">{t(autosave.durable ? "offline.banner" : "offline.bannerNotKept", { count: autosave.status.pending })}</Callout>
      ) : null}
      {onReview ? (
        <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => { setSeen(true); onReview(); }}>{t("review.backToReview")}</Button>
      ) : null}
      {notTaken > 0 ? (
        <Callout
          tone="danger" role="alert"
          action={<Button type="button" size="sm" variant="outline" className="min-h-11" onClick={autosave.dismissRefused}>{t("save.notTakenOk")}</Button>}
        >
          {/* Counts that went out before may have landed all the same: the server checks access before it dedupes. */}
          {t(autosave.status.unsure === notTaken ? "save.maybeNotTaken" : editable ? "save.notTakenHere" : "save.notTaken", { count: notTaken, reason: notTakenReason(header) })}
        </Callout>
      ) : null}
      {readOnlyNote ? <Callout role="status">{readOnlyNote}</Callout> : null}
      {nothingForYou ? <Callout role="status">{t("recount.nothingForYou")}</Callout>
        : recount && editable ? <Callout role="status">{t("sheet.recountHint")}</Callout> : null}
      {othersHidden && !nothingForYou ? <p className="text-sm text-muted-foreground">{t("recount.othersHidden")}</p> : null}

      <div className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="text-sm font-medium" data-testid="count-progress">{t("sheet.progress", { count: totals.counted, total: totals.lines, n: percent })}</p>
          {/* Counts that didn't save stay in view (with Retry) after the round stops taking counts. */}
          {editable || autosave.status.unsaved > 0 ? <SaveStatusLine t={t} autosave={autosave} /> : null}
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
        </div>
      </div>

      {editable && autosave.status.invalid ? <Callout tone="danger" role="alert">{t("entry.invalidCount", { count: autosave.status.invalid })}</Callout> : null}
      {totals.newStock > 0 ? <Callout tone="warning" role="status">{t("sheet.newStock", { total: newStockText(totals.newStock) })}</Callout> : null}
      {header.lineCapReached ? <Callout tone="warning" role="status">{t("errors.lineCap")}</Callout> : null}

      {/* Present before any card arrives, so a new conflict is announced. */}
      <div aria-live="polite" className={autosave.conflicts.length ? "grid gap-4" : "sr-only"}>
        {autosave.conflicts.map((conflict) => (
          <ConflictCard key={conflict.lineId} t={t} conflict={conflict} label={labelOf(conflict.lineId)} autosave={autosave} />
        ))}
      </div>

      <FindBox
        t={t} branchId={branchId} header={header} search={search} onSearch={setSearch} find={find} onFind={setFind}
        onMatch={(variantId, label, lots) => {
          setSearch("");
          setFind(null);
          if (lots) setLotsOpen({ variantId, label });
          else setPinned(variantId);
        }}
        onFoundLot={(variantId, label) => { setFind(null); setLotsOpen({ variantId, label, foundFirst: true }); }}
      />

      {pinnedItem ? (
        <Card className="overflow-hidden" data-testid="count-pinned" aria-label={pinnedItem.label}>
          <ul>
            <ItemRow
              key={pinnedItem.variantId} t={t} item={pinnedItem} now={now} blind={blind} canEdit={canEdit} autosave={autosave}
              onOpenLots={() => openItem(pinnedItem)} autoFocus
            />
          </ul>
        </Card>
      ) : null}

      <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label={t("filters.label")}>
        {chips.map((chip) => (
          <button
            key={chip.value}
            type="button"
            aria-pressed={filter === chip.value}
            onClick={() => setFilter(chip.value)}
            className={cn(
              "min-h-11 min-w-11 shrink-0 whitespace-nowrap rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              filter === chip.value ? "border-foreground bg-foreground text-background" : "border-border bg-background hover:bg-muted",
            )}
          >
            {chip.label}
          </button>
        ))}
      </div>

      <Card className="overflow-hidden">
        {lines.status === "LoadingFirstPage" ? <SkeletonRows label={t("sheet.loading")} rows={4} /> : shown.length === 0 && (query || lines.status === "Exhausted") ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">{query ? t("find.noLoaded") : t("sheet.empty")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((item) => (
              <ItemRow key={item.variantId} t={t} item={item} now={now} blind={blind} canEdit={canEdit} autosave={autosave} onOpenLots={() => openItem(item)} />
            ))}
          </ul>
        )}
      </Card>
      {lines.status === "CanLoadMore" || lines.status === "LoadingMore" ? (
        <Button type="button" variant="outline" className="min-h-11 justify-self-center" disabled={lines.status === "LoadingMore"} onClick={() => lines.loadMore(STOCK_PAGE_SIZE)}>
          {t("sheet.loadMore")}
        </Button>
      ) : null}

      {/* Sticky inside the page, so it never covers the admin sidebar on a wide screen. */}
      {header.permissions.canSend && !nothingForYou ? (
        <div className="sticky bottom-0 z-20 border-t border-border bg-background/95 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/80" data-testid="count-send-bar">
          <div className="flex w-full flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {autosave.status.invalid ? <span className="text-sm text-destructive">{t("send.fixFirst", { count: autosave.status.invalid })}</span>
              : offline ? <span className="text-sm text-muted-foreground">{t("offline.sendBlocked")}</span> : null}
            <Button
              type="button" className="min-h-11" disabled={autosave.status.invalid > 0 || offline}
              onClick={() => { void autosave.flush(); setSending(true); }}
            >
              {recount ? t("send.sendRecount") : t("send.review")}
            </Button>
          </div>
        </div>
      ) : null}

      {lotsOpen ? (
        <CountLotsScreen
          t={t} branchId={branchId} sessionId={sessionId} variantId={lotsOpen.variantId} label={lotsOpen.label}
          lines={lotLines} blind={blind} canEdit={canEdit} canAddLots={editable && header.state === "counting"}
          autosave={autosave} foundFirst={lotsOpen.foundFirst}
          onDone={() => nextItem(lotsOpen.variantId)} onClose={() => { void autosave.flush(); setLotsOpen(null); }}
        />
      ) : null}
      {sending ? <SendForReviewSheet t={t} branchId={branchId} branchName={branchName} header={header} autosave={autosave} onClose={() => setSending(false)} /> : null}
      {cancelling ? <CancelCountSheet t={t} branchId={branchId} sessionId={sessionId} onClose={() => setCancelling(false)} /> : null}
      {/* "Back online · 5 counts sent", above the send bar. */}
      <Toast current={toast.current} dismiss={toast.dismiss} className="bottom-[calc(var(--admin-tab-bar,0px)+5.5rem)]" />
    </div>
  );
}

/** Lines with a count kept on this phone that surely never went in: never sent, or answered as not taken. */
function linesNotTaken(entries: OutboxEntry[]) {
  const lost = entries.filter(({ sent, answer }) => !sent || answer?.kind === "conflict" || (answer?.kind === "refused" && !answer.unsure));
  return new Set(lost.map((entry) => entry.lineId)).size;
}

/** Why counts on lines this person can't type on now weren't taken (`save.notTaken`). */
function notTakenReason(header: CountHeader) {
  if (header.state === "cancelled") return "cancelled";
  if (header.state === "posting" || header.state === "posted") return "approved";
  return header.state === "review" ? "sent" : "access";
}

/** Why the sheet takes no counts from this person now, if it doesn't. */
function readOnlyText(t: CountCopy, header: CountHeader) {
  if (header.state === "review") return header.submittedAt ? t("sheet.sent", { time: staffTime(header.submittedAt) }) : t("states.review");
  if (header.state === "posting") return t("sheet.posting");
  if (header.state === "posted") return t("sheet.posted");
  if (header.state === "cancelled") return t("sheet.cancelled", { reason: header.cancelReason ?? "" });
  if (header.permissions.notCounter) return t("errors.notCounter");
  if (!header.permissions.canCount) return t("sheet.viewOnly");
  return null;
}

function ItemRow({ t, item, now, blind, canEdit, autosave, onOpenLots, autoFocus = false }: {
  t: CountCopy; item: CountItem; now: number; blind: boolean; canEdit: (line: CountLine) => boolean; autosave: CountAutosave; onOpenLots: () => void;
  autoFocus?: boolean;
}) {
  const line = item.lines[0];
  const fresh = item.lines.some(isNewStockPending);
  const tags = fresh ? <StatusBadge tone="warning" label={t("sheet.newStockTag")} /> : null;
  if (item.lots) {
    const done = item.lines.filter((row) => autosave.hasCount(row)).length;
    const expired = item.lines.filter((row) => (row.lotExpiresAt ?? Infinity) <= now).length;
    return (
      <li data-variant={item.variantId}>
        <button
          type="button"
          onClick={onOpenLots}
          className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-start text-sm transition hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="grid min-w-0 flex-1 gap-1">
            <span className="font-medium [overflow-wrap:anywhere]">{item.label}</span>
            <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {t("lots.progress", { count: done, total: item.lines.length })}
              {expired ? <StatusBadge tone="danger" label={t("lots.expiredCount", { count: expired })} /> : null}
              {item.lines.some((row) => autosave.waiting(row._id)) ? <StatusBadge tone="warning" label={t("offline.waiting")} /> : null}
              {tags}
            </span>
          </span>
          <span className="shrink-0 text-sm font-medium text-primary">{item.lines.some(canEdit) ? t("lots.open") : t("lots.view")}</span>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </li>
    );
  }
  const system = sheetSystemNumber(line, blind);
  const counted = autosave.countedOf(line);
  const editable = canEdit(line);
  const draft = autosave.draftOf(line._id);
  return (
    <li data-variant={item.variantId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
      <div className="grid min-w-0 flex-1 basis-36 gap-1 text-sm">
        <span className="font-medium [overflow-wrap:anywhere]">{item.label}</span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {line.sku ? <span className="[overflow-wrap:anywhere]">{line.sku}</span> : null}
          {system !== undefined ? <span>{t("system", { count: system })}</span> : null}
          {!editable && line.countedAt ? <span>{t("sheet.countedAt", { time: staffDateTime(line.countedAt) })}</span> : null}
          {tags}
        </span>
      </div>
      {editable ? <CountEntry t={t} line={line} label={item.label} autosave={autosave} blind={blind} autoFocus={autoFocus} /> : (
        <span className="grid justify-items-end gap-0.5">
          <span className="text-base font-medium tabular-nums">{counted ?? t("notCounted")}</span>
          {/* A count typed here that the round no longer took. */}
          {draft?.state === "refused" ? (
            <span className="text-xs text-destructive">{t(draft.unsure ? "save.lineMaybeTaken" : "save.lineNotTaken", { count: Number(draft.text.trim()) })}</span>
          ) : null}
        </span>
      )}
    </li>
  );
}

/** A round still listing its lines; a lead can retry one that stopped. */
function Preparing({ t, branchId, header }: { t: CountCopy; branchId: Id<"branches">; header: CountHeader }) {
  const retryCountPrepare = useMutation(api.commerce.stockCount.retryCountPrepare);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  async function retry() {
    setBusy(true);
    setFailure(null);
    try { await retryCountPrepare({ branchId, sessionId: header._id }); } catch (error) { setFailure(countError(t, error).text); } finally { setBusy(false); }
  }
  return (
    <div className="grid gap-4" data-testid="count-preparing">
      <div className="flex items-start gap-2">
        <ButtonLink href="/admin/stock/counts" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={t("send.backToCounts")}>
          <ArrowLeft aria-hidden className="size-5" />
        </ButtonLink>
        <h2 className="min-w-0 flex-1 font-serif text-xl font-semibold [overflow-wrap:anywhere]">{t("sheet.preparingTitle")}</h2>
        <StatusBadge tone={COUNT_STATE_TONE.preparing} label={t("states.preparing")} className="mt-2.5" />
      </div>
      {header.prepareFailed ? (
        <Callout
          tone="danger"
          role="alert"
          title={t("sheet.prepareFailed")}
          action={header.permissions.canLead ? <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={busy} onClick={() => void retry()}>{t("save.retry")}</Button> : undefined}
        >
          {header.permissions.canLead ? t("sheet.prepareFailedLead") : t("sheet.prepareFailedAsk")}
        </Callout>
      ) : (
        <Callout role="status">{t("sheet.preparing", { count: header.totals.lines })}</Callout>
      )}
      {failure ? <Callout tone="danger" role="alert">{failure}</Callout> : null}
      {header.permissions.canCancel ? (
        <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => setCancelling(true)}>{t("cancel.open")}</Button>
      ) : null}
      {cancelling ? <CancelCountSheet t={t} branchId={branchId} sessionId={header._id} onClose={() => setCancelling(false)} /> : null}
    </div>
  );
}

/** Find or scan: filters the loaded rows as you type; Enter (or a scanner) looks the code up on the server. */
function FindBox({ t, branchId, header, search, onSearch, find, onFind, onMatch, onFoundLot }: {
  t: CountCopy; branchId: Id<"branches">; header: CountHeader; search: string; onSearch: (value: string) => void;
  find: { code: string; result: FindResult } | null; onFind: (value: { code: string; result: FindResult } | null) => void;
  onMatch: (variantId: Id<"productVariants">, label: string, lots?: boolean) => void; onFoundLot: (variantId: Id<"productVariants">, label: string) => void;
}) {
  const convex = useConvex();
  const addCountItem = useMutation(api.commerce.stockCount.addCountItem);
  const [busy, setBusy] = useState(false);

  async function lookUp(event: FormEvent) {
    event.preventDefault();
    const code = search.trim();
    if (!code || busy) return;
    setBusy(true);
    try {
      const result = await convex.query(api.commerce.stockCount.findCountItem, { branchId, sessionId: header._id, code });
      if (result.kind === "match") onMatch(result.variantId, result.label, result.lots);
      else onFind({ code, result });
    } catch (error) {
      onFind({ code, result: { kind: "error", text: countError(t, error).text } });
    } finally {
      setBusy(false);
    }
  }

  async function add(variantId: Id<"productVariants">, label: string) {
    setBusy(true);
    try {
      await addCountItem({ branchId, sessionId: header._id, variantId });
      onMatch(variantId, label);
    } catch (error) {
      const { code, text } = countError(t, error);
      onFind({ code: find?.code ?? "", result: code === "COUNT_ITEM_NO_LOTS" ? { kind: "noLots", variantId, label, text } : { kind: "error", text } });
    } finally {
      setBusy(false);
    }
  }

  const result = find?.result;
  return (
    <div className="grid gap-2">
      <form onSubmit={(event) => void lookUp(event)} className="relative" role="search">
        <ScanLine aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          aria-label={t("find.label")}
          placeholder={t("find.placeholder")}
          value={search}
          onChange={(event) => { onSearch(event.target.value); if (find) onFind(null); }}
          className="min-h-11 pl-9 text-base"
        />
      </form>
      {result ? (
        <div role="status" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm" data-testid="count-find">
          {result.kind === "none" ? (
            <p>{t("find.none", { code: find!.code })}</p>
          ) : result.kind === "error" ? (
            <p className="text-destructive">{result.text}</p>
          ) : result.kind === "notInCount" ? (
            <>
              <p className="font-medium [overflow-wrap:anywhere]">{t("find.notInCount", { product: result.label })}</p>
              {header.permissions.canAddItems ? (
                <Button type="button" className="min-h-11 justify-self-start" disabled={busy} onClick={() => void add(result.variantId, result.label)}>{t("find.add")}</Button>
              ) : <p className="text-muted-foreground">{t("find.askLead")}</p>}
            </>
          ) : result.kind === "noLots" ? (
            <>
              <p className="[overflow-wrap:anywhere]">{result.text}</p>
              <Button type="button" className="min-h-11 justify-self-start" onClick={() => onFoundLot(result.variantId, result.label)}>{t("lots.found")}</Button>
            </>
          ) : (
            <>
              <p className="font-medium">{t("find.choose", { count: result.options.length })}</p>
              <ul className="grid gap-1">
                {result.options.map((option) => (
                  <li key={option.variantId}>
                    <Button type="button" variant="outline" className="min-h-11 w-full justify-start whitespace-normal text-start" onClick={() => onMatch(option.variantId, option.label)}>
                      {option.label}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
