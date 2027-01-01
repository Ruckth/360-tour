import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EmptyState, pluralize, SkeletonRows, STACKED_TABLE } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Toast, useToast } from "@/components/ui/toast";
import Link from "@/platform/link";
import { useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { ChaseItemActions } from "./ChaseActions";
import { ChaseShareAction } from "./ChaseShare";
import { chasePath, dueText, FILTER_LABELS, lastOutcomeText, nextAction, outreachNote, ownerText, reasonText, type ChaseQueuePage, type ChaseRow } from "./customer-chase";
import { clearCursors, contactLabel, customerPath, initials, readCursors, saveCursors, TOUCH, type ChaseFilter } from "./customer-ui";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useListReturn } from "./useListReturn";

/** This tab's To chase page, kept while staff open a profile or bill and come back. */
const PAGE_KEY = "admin:customers:chase";
/** Forgets the saved page, so a page that can't load (a stale cursor) reopens at page one. */
export const clearChasePage = () => clearCursors(PAGE_KEY);

const PAGE_SIZE = 20;
const EMPTY: Record<ChaseFilter, string> = {
  all: "Nothing to chase. Balances, packages and vouchers ending within 14 days, and follow-ups show here when they are due.",
  balances: "No open balances to chase.",
  expiring: "No packages or vouchers end within 14 days.",
  dueNow: "Nothing due now. Balances, packages and vouchers ending soon, and follow-ups show here once they are due today or overdue.",
  followUps: "No open follow-ups. Add one from a customer’s profile.",
  outreach: "No outreach due. Review requests, return offers, birthdays and anniversaries show here for guests who agreed to marketing.",
};

/**
 * The directory's To chase view: one row per customer, earliest due first (overdue, then today, then
 * upcoming), with the reason, amount or date, owner, due date and one next action. Fixed pages of 20
 * with Previous and Next; a new filter or business date starts at page one. The page is kept for this
 * staff member and date, so coming back from a profile or bill (breadcrumb or Back) reopens it on the
 * row they left from.
 */
export function ChaseQueue({ filter }: { filter: ChaseFilter }) {
  const today = useResortBusinessDate();
  const owner = useStaffAccess().email ?? "";
  const key = `${owner}|${today}|${filter}`;
  const [paging, setPaging] = useState(() => ({ key, cursors: readCursors(PAGE_KEY, key) }));
  if (paging.key !== key) setPaging({ key, cursors: readCursors(PAGE_KEY, key) });
  const cursors = paging.cursors;
  useEffect(() => saveCursors(PAGE_KEY, paging.key, paging.cursors), [paging]);
  const result = useQuery(api.pos.customerFollowUps.chaseQueue, { filter, today, paginationOpts: { numItems: PAGE_SIZE, cursor: cursors.at(-1) ?? null } });
  const [shown, setShown] = useState<ChaseQueuePage | undefined>(result);
  if (result !== undefined && result !== shown) setShown(result);
  const toast = useToast();
  // The coupon copied last is offered first on the next row.
  const [offer, setOffer] = useState<string>();
  const region = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (result === undefined || !moved.current) return;
    moved.current = false;
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView?.({ block: "start" });
  }, [result]);
  const go = (next: (string | null)[]) => { moved.current = true; setPaging({ key, cursors: next }); };
  const loading = result === undefined;
  const first = cursors.length === 1;
  const hasNext = Boolean(shown && !shown.isDone && shown.continueCursor);
  const section = useRef<HTMLElement>(null);
  const back = useListReturn({
    href: chasePath(filter), label: filter === "all" ? "To chase" : `To chase · ${FILTER_LABELS[filter]}`,
    ids: loading ? undefined : shown?.page.map((row) => row.customerId), container: region, fallback: section,
  });

  return (
    <div className="grid gap-3">
      <section ref={section} tabIndex={-1} aria-label={`To chase: ${FILTER_LABELS[filter]}`} className="overflow-hidden max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:bg-transparent rounded-xl border border-border bg-card outline-none" onClickCapture={back.onClickCapture}>
        <p role="status" className="sr-only">{loading || !shown ? "" : pluralize(shown.page.length, "customer") + (shown.isDone ? "" : " on this page")}</p>
        {shown === undefined || (loading && shown.page.length === 0) ? <SkeletonRows label="Loading To chase" rows={4} />
          : shown.page.length === 0 && first && !hasNext ? <EmptyState>{EMPTY[filter]}</EmptyState>
          : (
            <div ref={region} role="group" tabIndex={-1} aria-busy={loading} aria-label="To chase list" inert={loading} className={cn("outline-none", loading && "opacity-60")}>
              {shown.page.length === 0 ? <EmptyState>{hasNext ? "Nothing on this page. Try the next page." : "Nothing on this page. Go back a page."}</EmptyState> : (
                <table className={STACKED_TABLE.table}>
                  <thead className={STACKED_TABLE.head}>
                    <tr>
                      <th scope="col" className={STACKED_TABLE.th}>Guest</th>
                      <th scope="col" className={STACKED_TABLE.th}>Reason</th>
                      <th scope="col" className={STACKED_TABLE.th}>Due</th>
                      <th scope="col" className={STACKED_TABLE.th}>Owner</th>
                      <th scope="col" className={STACKED_TABLE.th}>Action</th>
                    </tr>
                  </thead>
                  <tbody className={STACKED_TABLE.body}>
                    {shown.page.map((row) => <QueueRow key={`${row.customerId}:${row.item.key}`} row={row} onSaved={(message) => toast.show(message)} offer={offer} onOffer={setOffer} />)}
                  </tbody>
                </table>
              )}
              {!first || hasNext ? (
                <nav aria-label="To chase pages" className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-3">
                  <span className="mr-auto text-xs text-muted-foreground">{loading ? "Loading…" : `Page ${cursors.length}`}</span>
                  <Button variant="ghost" disabled={first || loading} onClick={() => go(cursors.slice(0, -1))}><ChevronLeft aria-hidden className="size-4" /> Previous</Button>
                  <Button variant="ghost" disabled={!hasNext || loading} onClick={() => go([...cursors, shown.continueCursor])}>Next <ChevronRight aria-hidden className="size-4" /></Button>
                </nav>
              ) : null}
            </div>
          )}
      </section>
      <Toast {...toast} />
    </div>
  );
}

const DUE_STYLE = { overdue: "font-medium text-destructive", today: "font-medium text-emerald-700 dark:text-emerald-400", upcoming: "" } as const;

function QueueRow({ row, onSaved, offer, onOffer }: { row: ChaseRow; onSaved: (message: string) => void; offer: string | undefined; onOffer: (couponId: string) => void }) {
  const { item } = row;
  const action = nextAction(item, customerPath(row.customerId));
  const outcome = lastOutcomeText(item);
  const consent = outreachNote(item);
  return (
    <tr data-return-id={row.customerId} className={cn(STACKED_TABLE.row, "lg:align-middle")}>
      <td className={STACKED_TABLE.cell}>
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold">{initials(row.name)}</span>
          <div className="min-w-0">
            <Link data-return-focus href={customerPath(row.customerId)} className={cn("inline-flex items-center font-semibold [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>{row.name}</Link>
            <p className="text-xs text-muted-foreground">{contactLabel(row.contact)}</p>
          </div>
        </div>
      </td>
      <td data-label="Reason" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled)}>
        <span className="[overflow-wrap:anywhere]">{reasonText(item)}</span>
        {consent ? <span className="block text-xs text-muted-foreground">{consent}</span> : null}
        {row.more > 0 ? <span className="block text-xs text-muted-foreground">+{pluralize(row.more, "more item")}</span> : null}
        {outcome ? <span className="block text-xs text-muted-foreground">Last: {outcome}</span> : null}
        {row.updating ? <span className="block text-xs text-muted-foreground">Updating…</span> : null}
      </td>
      <td data-label="Due" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, "tabular-nums")}>
        <span className={DUE_STYLE[item.dueState]}>{dueText(item)}</span>
        {item.snoozedUntil ? <Badge variant="muted" className="ml-2">Snoozed</Badge> : null}
      </td>
      <td data-label="Owner" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, !item.owner && "text-muted-foreground")}>{ownerText(item)}</td>
      <td className={STACKED_TABLE.cell}>
        <div className="-ml-4 flex flex-wrap items-center gap-1">
          {action.href ? <ButtonLink data-return-link href={action.href} variant="ghost" aria-label={`${action.label}: ${row.name}`}>{action.label}</ButtonLink> : null}
          <ChaseShareAction item={item} name={row.name} onCopied={onSaved} offer={offer} onOffer={onOffer} />
          <ChaseItemActions customerId={row.customerId} item={item} name={row.name} onSaved={onSaved} outcomeButton={!action.href} />
        </div>
      </td>
    </tr>
  );
}
