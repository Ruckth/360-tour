import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { BedDouble, Link2, MessageCircle, Package, Receipt, Sparkles, Ticket, TriangleAlert, UserRound, Wallet } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { orderPath } from "@/components/checkout/checkout-source";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import Link from "@/platform/link";
import { displayDate } from "@/components/admin/admin-bookings-shared";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { byMonth, eventText, type TimelineEvent } from "./customer-history";
import { bookingPath } from "./customer-stays";
import { chatPath, TOUCH } from "./customer-ui";

const ICONS = { stay: BedDouble, receipt: Receipt, visit: Sparkles, package: Package, voucher: Ticket, credit: Wallet, link: Link2, profile: UserRound, chat: MessageCircle } as const;

/** Where a row opens, if anywhere: its booking or its receipt in Checkout. */
function eventLink(event: TimelineEvent) {
  if (event.kind === "stay" || event.kind === "link") return { href: bookingPath(event.bookingId), label: "Open booking" };
  if (event.kind === "receipt") return { href: orderPath(event.orderId), label: "Open receipt" };
  // Chats checks its own access when it opens.
  if (event.kind === "chat") return { href: chatPath(event.conversationId), label: "Open chat" };
  return null;
}

/**
 * A customer's history, newest first, grouped by month: stays, receipts, visits, packages and
 * vouchers, stay links, profile changes, linked chats, including profiles merged into this one. Fixed pages of
 * about 20 with Previous and Next; each page is its own server read below a cursor.
 * `only="activity"`: profile changes, stay links and chats only (the money rows are on Transactions).
 * `toolbar` sits beside the heading (the History card's view switch).
 */
export function CustomerTimeline({ customerId, className, id, only, title = "Timeline", hideTitle = false, toolbar }: {
  customerId: Id<"customers">; className?: string; id?: string; only?: "activity"; title?: string; toolbar?: ReactNode;
  /** The tab above already carries the name: keep the heading for screen readers and paging focus only. */
  hideTitle?: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // The cursors of the pages opened so far; the last one is on screen.
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const moved = useRef(false);
  const page = useQuery(api.pos.customerHistory.customerTimeline, { customerId, cursor: cursors[cursors.length - 1], ...(only ? { only } : {}) });
  const pageNumber = cursors.length;
  useEffect(() => {
    if (!moved.current || page === undefined) return;
    moved.current = false;
    heading.current?.focus();
  }, [page]);
  const go = (next: (string | null)[]) => { moved.current = true; setCursors(next); };

  return (
    <section id={id} aria-labelledby={headingId} className={cn("grid content-start gap-3", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 ref={heading} id={headingId} tabIndex={-1} className={cn("text-lg font-semibold outline-none", hideTitle && "sr-only")}>{title}</h3>
        <div className="flex flex-wrap items-center gap-3">
          {pageNumber > 1 ? <span className="text-sm text-muted-foreground">Page {pageNumber}</span> : null}
          {toolbar}
        </div>
      </div>
      {page === undefined ? <SkeletonRows label="Loading history" rows={4} />
        : page.events.length === 0 ? (
          <EmptyState compact>{pageNumber > 1 ? "Nothing more on this page." : only ? "No activity yet. Profile changes, stay links and chats show here." : "No history yet. Stays, receipts, visits and package or voucher use show here."}</EmptyState>
        ) : (
          <div className="grid gap-4">
            {byMonth(page.events).map((group) => (
              <div key={group.month} className="grid gap-1">
                <h4 className="admin-eyebrow">{group.month}</h4>
                <ul className="grid divide-y divide-border">
                  {group.events.map((event) => <TimelineRow key={event.key} event={event} />)}
                </ul>
              </div>
            ))}
          </div>
        )}
      {page?.partial ? (
        <p className="flex gap-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          This history is too long to read in full, so some events on this page may be missing.
        </p>
      ) : null}
      {pageNumber > 1 || page?.next ? (
        <nav aria-label={`${title} pages`} className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={pageNumber === 1} onClick={() => go(cursors.slice(0, -1))}>Newer</Button>
          <Button variant="outline" disabled={!page?.next} onClick={() => page?.next && go([...cursors, page.next])}>Older</Button>
        </nav>
      ) : null}
    </section>
  );
}

function TimelineRow({ event }: { event: TimelineEvent }) {
  const Icon = ICONS[event.kind];
  const text = eventText(event);
  const link = eventLink(event);
  const when = event.kind === "stay" ? displayDate(event.checkIn) : staffDateTime(event.at);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 py-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <Icon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
      <div className="grid min-w-0 gap-0.5">
        <span className="font-medium [overflow-wrap:anywhere]">{text.title}</span>
        {text.detail ? <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{text.detail}</span> : null}
        {event.from ? <span><Badge variant="muted">From merged profile {event.from}</Badge></span> : null}
      </div>
      <div className="col-start-2 flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-start-3 sm:justify-end sm:text-right">
        {text.amount ? <span className="font-medium tabular-nums">{text.amount}</span> : null}
        <span className="text-xs text-muted-foreground tabular-nums">{when}</span>
        {link ? (
          <Link href={link.href} aria-label={`${link.label}: ${text.title}`} className={cn("text-xs underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH, "inline-flex items-center")}>{link.label}</Link>
        ) : null}
      </div>
    </li>
  );
}
