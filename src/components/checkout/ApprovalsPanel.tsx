import { useMutation, usePaginatedQuery, useQueries } from "convex/react";
import { api } from "convex/_generated/api";
import Link from "@/platform/link";
import type { AppHref } from "@/platform/href";
import { keepFocusOnClose } from "@/lib/focus-return";
import { useNow } from "@/lib/staff-bookings";
import { ShieldCheck } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Toast, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { useStoredState } from "@/lib/use-stored-state";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { DAY_MS } from "convex/shared/time";
import { personName } from "./staff-approvals";
import type { ApprovalId, ApprovalQueueRow, ApprovalQueueStatus } from "./types";
import { CheckoutDialogContent } from "./CheckoutLayers";

// The request list, its cards and the return and edit approvals load when the panel first opens.
const ApprovalsList = lazy(() => import("./ApprovalsList"));


/** Marks the approvals button and panel: using them leaves an open checkout sheet as it is (CheckoutLayers). */
const APPROVALS_AREA = "data-approvals";

/** Purchase requests waiting for this person: a link beside the queue, never part of its number. */
export type StockRequestsLink = { href: AppHref; label: ReactNode };

/**
 * The approvals queue as the admin's navigation shows it (AdminApprovals): the number waiting and a
 * way to open the panel, or, when the queue failed to load, a way to try again.
 */
export type ApprovalsHandle =
  | { state: "ready"; count: number; more: boolean; missed: number; heldGoods: string | null; requests: StockRequestsLink | null; open: (opener: HTMLElement | null) => void }
  | { state: "unavailable"; retry: () => void };

/**
 * Staff controls: a Cashier badge for cashiers; for whoever approves refunds and discounts, the Approvals button with
 * the number waiting, which opens the approvals panel over the current page. With `publish`, the
 * panel has no button of its own: it hands the queue to `publish` for the navigation to show.
 * `linked`: the request a staff message is about; the panel opens on it.
 */
export function CheckoutStaffControls({ heldGoods = null, requests = null, publish, linked }: { heldGoods?: string | null; requests?: StockRequestsLink | null; publish?: (handle: ApprovalsHandle | null) => void; linked?: string } = {}) {
  const access = useStaffAccess();
  if (access.capabilities.approve) return <ApprovalsButton heldGoods={heldGoods} requests={requests} publish={publish} linked={linked as ApprovalId | undefined} />;
  if (access.role === "cashier") return <Badge variant="outline" data-testid="cashier-badge">Cashier</Badge>;
  return null;
}

// Every control here is at least 44 × 44 px with any pointer (a mouse included), as at the till.
const PANEL_TARGETS = "[&_button]:min-h-11 [&_button]:min-w-11";
/** Requests per page, as staffApprovals.pendingPage allows. */
const APPROVAL_PAGE = 20;

/**
 * Whether a queue row can still be decided: the queue marks a request from before commerce whose
 * rules or business day have moved on `actionable: false`. It still lists, but isn't counted or opened first.
 */
const isActionable = (row: ApprovalQueueRow) => row.actionable !== false;

/**
 * Pages read on their own while none of what's loaded can be approved: a manager's own requests
 * (a cashier who was promoted) never show to them, so a first page can hold none they may review.
 * Each page reads at most 21 requests; past this many, Show more requests keeps going.
 */
export const AUTO_PAGES = 5;

/** Each request's live status (staffApprovals.queueStatus), so a request decided elsewhere drops out at once. */
function useQueueStates(rows: ApprovalQueueRow[]) {
  const ids = rows.map((row) => row._id).join(",");
  const requests = useMemo(() => Object.fromEntries(
    (ids ? ids.split(",") : []).map((id) => [id, { query: api.pos.staffApprovals.queueStatus, args: { requestId: id as ApprovalId } }]),
  ), [ids]);
  return useQueries(requests) as Record<string, ApprovalQueueStatus | Error | undefined>;
}

/**
 * The queue is one cursor-paged list of compact rows (staffApprovals.pendingPage), newest first.
 * Only the selected request reads its detail, so the panel never fans out to orders or details.
 * "Nothing waiting" shows only once the server says there are no more pages.
 */
function ApprovalsButton({ heldGoods, requests, publish, linked }: { heldGoods: string | null; requests: StockRequestsLink | null; publish?: (handle: ApprovalsHandle | null) => void; linked?: ApprovalId }) {
  // One cursor-paged compact list; only the selected request's detail is read (no per-row order or detail reads).
  const page = usePaginatedQuery(api.pos.staffApprovals.pendingPage, useStaffAccess().capabilities.approve ? {} : "skip", { initialNumItems: APPROVAL_PAGE });
  const rows = page.results;
  const [open, setOpen] = useState(Boolean(linked));
  const now = useNow(10_000);
  const candidates = useMemo(() => rows.filter(row => row.expiresAt > now && isActionable(row)), [rows, now]);
  const states = useQueueStates(candidates);
  // Read apart from the queue: if it fails, requests that wait still show.
  const history = useQueryStatus(api.pos.staffApprovals.recentExpired, {}).data;
  // Requests that ran out in the last day and nobody looked at on this device.
  const [seenUntil, setSeenUntil] = useStoredState("approvals-missed-seen", "0");
  const newestMissed = history?.[0]?.expiresAt ?? 0;
  const missed = history?.filter((row) => !row.askedAgain && row.expiresAt > Math.max(now - DAY_MS, Number(seenUntil))).length ?? 0;
  useEffect(() => { if (open && newestMissed > Number(seenUntil)) setSeenUntil(String(newestMissed)); }, [open, newestMissed, seenUntil, setSeenUntil]);
  const checking = !!states && candidates.some(row => states[row._id] === undefined);
  const actionable = useMemo(() => candidates.filter(row => !states || states[row._id] === "pending"), [candidates, states]);
  const sortedRows = useMemo(() => {
    const eligible = new Set(actionable.map(row => row._id));
    return [...actionable, ...rows.filter(row => !eligible.has(row._id))];
  }, [rows, actionable]);
  const [notice, setNotice] = useState("");
  const [selectedId, setSelectedId] = useState<ApprovalId | null>(linked ?? null);
  // The one open request: the one tapped, else the one that can be decided and expires first.
  const selected = rows.find((row) => row._id === selectedId) ?? actionable.reduce<ApprovalQueueRow | null>((soonest, row) => (!soonest || row.expiresAt < soonest.expiresAt ? row : soonest), null);
  // The cashier who waits sees who is looking (staffApprovals.markSeen). A courtesy: a failure changes nothing.
  const markSeen = useMutation(api.pos.staffApprovals.markSeen);
  const looking = open && selected && states[selected._id] === "pending" ? selected._id : null;
  useEffect(() => { if (looking) markSeen({ requestId: looking }).catch(() => {}); }, [looking, markSeen]);
  // The linked request isn't waiting any more: say what became of it.
  const linkedGone = linked && open && page.status !== "LoadingFirstPage" && !rows.some((row) => row._id === linked) ? linked : null;
  const linkedStatus = useQueryStatus(api.pos.staffApprovals.queueStatus, linkedGone ? { requestId: linkedGone } : "skip");
  const asker = history?.find((row) => row._id === linkedGone);
  const linkedNote = !linkedGone || linkedStatus.status === "pending" || linkedStatus.data === "pending" ? ""
    : linkedStatus.data === "expired" ? `This request ran out. Ask ${asker ? personName(asker.requesterEmail) : "the cashier"} to send it again.` : "This request is already answered.";
  // The last decision's result, shown as a toast once the panel has closed and the page is
  // readable again (the open sheet hides the rest of the page from screen readers).
  const closedWith = useRef("");
  const toast = useToast();
  const more = page.status === "CanLoadMore" || page.status === "LoadingMore";
  const count = actionable.length;

  // Nothing here can be approved but older pages exist: read the next one, a few times at most.
  const [autoPages, setAutoPages] = useState(0);
  const { status, loadMore } = page;
  useEffect(() => {
    if (status !== "CanLoadMore" || count || checking || autoPages >= AUTO_PAGES) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- counts pages this effect asked for, so it stops after AUTO_PAGES; the next page arrives from the server, not from render
    setAutoPages(autoPages + 1);
    loadMore(APPROVAL_PAGE);
  }, [status, count, checking, autoPages, loadMore]);
  const searching = !count && more && (page.status === "LoadingMore" || autoPages < AUTO_PAGES);

  // Opened from the navigation (`publish`): focus goes back to `opener` when the panel closes.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    publish?.({ state: "ready", count, more, missed, heldGoods, requests, open: (from) => { opener.current = from; setOpen(true); } });
  }, [publish, count, more, missed, heldGoods, requests]);
  useEffect(() => (publish ? () => publish(null) : undefined), [publish]);

  // Read the queue as it is when the decision lands, not as it was when Approve was tapped.
  const rowsNow = useRef(rows);
  useEffect(() => { rowsNow.current = rows; }, [rows]);
  // Another manager can clear what's left while the panel shows a result: close then too.
  useEffect(() => {
    if (!open || rows.length || more || !notice) return;
    closedWith.current = notice;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the closing message lives in a ref (a decision landing after the queue empties overwrites it before onCloseAutoFocus reads it), and render can't write refs
    setNotice("");
    setOpen(false);
  }, [open, rows.length, more, notice]);

  /** `result` is empty while a decision is on its way: the line of the one before goes, so the panel never closes with it. */
  function onDecided(requestId: string, result: string) {
    if (!result) {
      setNotice("");
      return;
    }
    const others = rowsNow.current.filter((row) => row._id !== requestId).length;
    setSelectedId(null);
    // Older pages may still hold requests: keep the panel open on them.
    if (others || more) {
      setNotice(result);
      return;
    }
    // That was the last one: close, and say what happened.
    setNotice("");
    closedWith.current = result;
    setOpen(false);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) { setNotice(""); setSelectedId(null); } }}>
        {publish ? null : (
          <DialogTrigger asChild>
            <Button
              variant="outline"
              className="shrink-0 border-gold/60 text-gold-text hover:bg-gold/10 hover:text-gold-text"
              data-testid="approvals-button"
              {...{ [APPROVALS_AREA]: "" }}
            >
              <ShieldCheck aria-hidden className="size-4" />
              Approvals
              {heldGoods ? <span className="sr-only">, {heldGoods}</span> : null}
              {count ? (
                <span data-approval-count="" className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-gold px-1.5 text-xs font-semibold text-navy font-sans tabular-nums">
                  {count}{more ? "+" : ""}
                  <span className="sr-only"> waiting</span>
                </span>
              ) : missed ? (
                <span data-approval-count="" className="inline-flex h-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold text-white font-sans tabular-nums">{missed} missed</span>
              ) : null}
            </Button>
          </DialogTrigger>
        )}
        <CheckoutDialogContent
          panel
          className={cn("gap-3 max-md:h-[85dvh] max-md:content-start", PANEL_TARGETS)}
          {...{ [APPROVALS_AREA]: "" }}
          // Focus the title, not the first control: that would open an ⓘ tip or arm Decline.
          onCloseAutoFocus={(event) => {
            if (closedWith.current) toast.show(closedWith.current);
            closedWith.current = "";
            // Opened from the navigation, the dialog has no trigger to return focus to: back to what opened
            // it, as other dialogs do (kept while a page loads, which then places focus).
            if (!publish) return;
            event.preventDefault();
            // The opener may be gone now (the window resized): then the Approvals button or phone
            // Menu on screen, else the page heading, without scrolling to it.
            const shown = (el: HTMLElement | null) => !!el?.isConnected && el.getClientRects().length > 0;
            const visible = [opener.current, ...document.querySelectorAll<HTMLElement>('[data-testid="approvals-button"], [data-admin-menu]')].find(shown);
            const back = visible ?? document.querySelector<HTMLElement>("main h1");
            opener.current = null;
            if (!keepFocusOnClose(back)) back?.focus({ preventScroll: !visible });
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>("[data-approvals-title]")?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle data-approvals-title="" tabIndex={-1} className="outline-none">Approvals</DialogTitle>
            <DialogDescription className="sr-only">Requests from cashiers waiting for a manager.</DialogDescription>
          </DialogHeader>
          {heldGoods ? <Link href="/admin/stock/purchasing?tab=holds&holdStatus=open" onClick={() => setOpen(false)} className="min-h-11 content-center text-sm font-medium underline">Held goods · {heldGoods}</Link> : null}
          {requests ? <Link href={requests.href} onClick={() => setOpen(false)} className="min-h-11 content-center text-sm font-medium underline">{requests.label}</Link> : null}
          <p role="status" className={notice ? "rounded-lg bg-muted/60 px-3 py-2 text-sm" : "sr-only"}>{notice}</p>
          {linkedNote ? <p role="status" className="rounded-lg bg-muted/60 px-3 py-2 text-sm">{linkedNote}</p> : null}
          {page.status === "LoadingFirstPage" ? (
            <Spinner label="Loading approvals" />
          ) : (
            <Suspense fallback={<Spinner label="Loading approvals" />}>
              <ApprovalsList
                rows={sortedRows} states={states} history={history} verifying={checking} selectedId={selected?._id ?? null} count={count} more={more} searching={searching}
                loadingMore={page.status === "LoadingMore"} elsewhere={!!requests} onMore={() => page.loadMore(APPROVAL_PAGE)} onSelect={setSelectedId} onDecided={onDecided}
              />
            </Suspense>
          )}
        </CheckoutDialogContent>
      </Dialog>
      <Toast {...toast} />
    </>
  );
}
