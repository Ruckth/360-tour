import { useForReach, useForToday } from "@/components/admin/customers/use-for-today";
import type { AppHref } from "@/platform/href";
import { api } from "convex/_generated/api";
import { Component, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { BedDouble, CalendarClock, MessageCircle, Plus, ReceiptText, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "@/platform/link";
import { staffCalendarHref } from "@/lib/staff-links";
import { staffDate, staffTime, useResortBusinessDate } from "@/shared/format/dates";
import { resortTodayIso, resortMidnight } from "convex/shared/time";
import { useDebounced } from "./admin-bulk";
import { guestLabel } from "./labels";
import { canOpenResortDesk } from "./admin-access";
import { useAdminNav, useStaffAccess } from "./staff-access";
import { contactLabel, customerPath } from "./customers/customer-ui";
import { TIER_LABEL } from "./customers/TierBadge";
import { OLDER_STAYS } from "./admin-bookings-shared";
import { matchingActions, readRecent, rememberRecord, useSearchActions, type RecentRecord } from "./search-shortcuts";
import { canDraftMarketing, MarketingSearchActions, MarketingSearchResults } from "./share/MarketingSearchResults";
import { StockSearchResults } from "./StockSearchResults";

const SHOWN = 5;

/** The Hotel link that opens one stay's sheet (see AdminBookingsView). */
function stayHref(bookingId: string): AppHref {
  return `/admin/hotel?booking=${encodeURIComponent(bookingId)}`;
}

function ActionLinks({ actions, onOpen }: { actions: ReturnType<typeof useSearchActions>; onOpen: () => void }) {
  if (!actions.length) return null;
  return (
    <section aria-label="Actions" className="grid">
      <h3 className={headingClass}>Actions</h3>
      {actions.map((action) => {
        const Icon = action.page === "/admin/checkout" ? ReceiptText : Plus;
        return (
          <Link key={action.href} href={action.href} className={linkClass} onClick={onOpen}>
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{action.label}</span>
          </Link>
        );
      })}
    </section>
  );
}

const RECENT_ICON = { customer: UserRound, stay: BedDouble, chat: MessageCircle, appointment: CalendarClock };

/** Under the empty search box: what to start, and the records opened from search on this device today. */
export function AdminSearchShortcuts({ onOpen }: { onOpen: () => void }) {
  const access = useStaffAccess();
  const nav = useAdminNav();
  const today = useResortBusinessDate();
  const actions = useSearchActions();
  const open = new Set<string>(nav.map((item) => item.href));
  // Access may have changed since: a record is listed only while its page still opens.
  const pages = { customer: "/admin/customers", stay: "/admin/hotel", chat: "/admin/chats", appointment: "/admin/staff/calendar" };
  const recent = readRecent(access.email ?? "", today).filter((record) => open.has(pages[record.kind]));
  return (
    <div role="group" aria-label="Search shortcuts" className="grid gap-2 px-2 pb-2 empty:hidden">
      {recent.length ? (
        <section aria-label="Recent" className="grid">
          <h3 className={headingClass}>Recent</h3>
          {recent.map((record) => {
            const Icon = RECENT_ICON[record.kind];
            return (
              <Link key={record.href} href={record.href} className={linkClass} onClick={() => { rememberRecord(access.email ?? "", today, record); onOpen(); }}>
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{record.label}</span>
              </Link>
            );
          })}
        </section>
      ) : null}
      <ActionLinks actions={actions} onOpen={onOpen} />
    </div>
  );
}

/** A link to one record: opening it puts it on this device's recent list. */
function RecordLink({ record, onOpen, children }: { record: RecentRecord; onOpen: () => void; children: ReactNode }) {
  const access = useStaffAccess();
  const today = useResortBusinessDate();
  return (
    <Link href={record.href} className={linkClass} onClick={() => { rememberRecord(access.email ?? "", today, record); onOpen(); }}>
      {children}
    </Link>
  );
}

/**
 * Customers, stays, chats, appointments, stock items and marketing records matching admin Search, plus the actions the typed words ask for, "New coupon"
 * and "New link" among them for people who can make those. Each source uses the destination
 * domain’s own bounded search and server authorization, and runs only
 * when this person's capabilities open that page. A result is shown only for the text it was
 * fetched for, so a slower earlier response never replaces newer results.
 */
export function AdminRecordSearch({ query, onOpen }: { query: string; onOpen: () => void }) {
  const access = useStaffAccess();
  const nav = useAdminNav();
  const actions = useSearchActions();
  const canOpenCustomerList = nav.some((item) => item.href === "/admin/customers");
  const canOpenHotel = canOpenResortDesk(access, "bookings");
  const canOpenChats = canOpenResortDesk(access, "chats");
  const canOpenSpa = access.capabilities.services;
  const canOpenMarketing = access.capabilities.marketing;
  const text = useDebounced(query.trim(), 300);
  const ready = text.length >= 2 && text.length <= 100 && text === query.trim();
  if (!ready) return null;
  const asked = matchingActions(text, actions);
  return (
    <div role="group" aria-label="Matching records" className="grid gap-2 px-2 pb-2 empty:hidden">
      {canOpenCustomerList && <SearchSource key={`customers:${text}`} label="Customers"><CustomerResults text={text} onOpen={onOpen} /></SearchSource>}
      {canOpenHotel && <SearchSource key={`stays:${text}`} label="Stays"><StayResults text={text} onOpen={onOpen} /></SearchSource>}
      {canOpenChats && <SearchSource key={`chats:${text}`} label="Chats"><ChatResults text={text} onOpen={onOpen} /></SearchSource>}
      {canOpenSpa && <SearchSource key={`appointments:${text}`} label="Appointments"><AppointmentResults text={text} onOpen={onOpen} /></SearchSource>}
      <StockSearchResults text={text} onOpen={onOpen} />
      {canOpenMarketing && <SearchSource key={`marketing:${text}`} label="Marketing"><MarketingSearchResults text={text} onOpen={onOpen} /></SearchSource>}
      <ActionLinks actions={asked} onOpen={onOpen} />
      {canDraftMarketing(access) && <MarketingSearchActions text={text} onOpen={onOpen} />}
    </div>
  );
}

class SearchSource extends Component<{ label: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    const { label, children } = this.props;
    if (!this.state.failed) return children;
    return (
      <section aria-label={label} className="grid gap-1 px-2 text-xs">
        <p role="alert">Could not search {label.toLowerCase()}.</p>
        <Button variant="link" type="button" className="h-auto min-h-9 justify-self-start p-0 text-xs underline pointer-coarse:min-h-11" onClick={() => this.setState({ failed: false })}>
          Retry {label.toLowerCase()} search
        </Button>
      </section>
    );
  }
}

type ResultProps = { text: string; onOpen: () => void };

function SearchLoading({ label }: { label: string }) {
  return <p role="status" className="px-2 text-xs text-sidebar-foreground/70">Searching {label}…</p>;
}

const linkClass = "flex min-h-9 min-w-0 items-center gap-2 rounded-md px-2 text-sm hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:min-h-11";
const headingClass = "px-2 text-xs font-medium text-sidebar-foreground/70";

/** The directory's own suggestions: name, phone ending or masked email, and tier. */
function CustomerResults({ text, onOpen }: ResultProps) {
  const result = useQuery(api.pos.customerSearch.customerSuggest, useForToday({ query: text }));
  if (result === undefined) return <SearchLoading label="customers" />;
  const customers = result.customers.slice(0, SHOWN);
  return customers.length ? (
    <section aria-label="Customers" className="grid">
      <h3 className={headingClass}>Customers</h3>
      {customers.map((customer) => (
        <RecordLink key={customer._id} record={{ kind: "customer", href: customerPath(customer._id), label: customer.name }} onOpen={onOpen}>
          <UserRound aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 py-1">
            <span className="block truncate">{customer.name}</span>
            <span className="block truncate text-xs text-sidebar-foreground/70">
              {[contactLabel(customer.contact), customer.tier && customer.tier !== "none" ? TIER_LABEL[customer.tier] : null].filter(Boolean).join(" · ")}
            </span>
          </span>
        </RecordLink>
      ))}
    </section>
  ) : null;
}

function StayResults({ text, onOpen }: ResultProps) {
  const result = useQuery(api.bookings.admin.searchBookings, useForReach({ query: text }));
  if (result === undefined) return <SearchLoading label="stays" />;
  const stayRows = result.stays.slice(0, SHOWN);
  return stayRows.length ? (
    <section aria-label="Stays" className="grid">
      <h3 className={headingClass}>Stays</h3>
      {stayRows.map((stay) => (
        <RecordLink key={stay._id} record={{ kind: "stay", href: stayHref(stay._id), label: stay.guestName }} onOpen={onOpen}>
          <BedDouble aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{stay.guestName}</span>
          <span className="shrink-0 text-xs text-sidebar-foreground/70">{staffDate(resortMidnight(stay.checkIn))}</span>
        </RecordLink>
      ))}
      {result.more || result.stays.length > SHOWN ? <p role="status" className="px-2 text-xs text-sidebar-foreground/70">More stays match. Type more to narrow them.</p> : null}
      {result.older ? <p role="status" className="px-2 text-xs text-sidebar-foreground/70">{OLDER_STAYS}</p> : null}
    </section>
  ) : null;
}

function ChatResults({ text, onOpen }: ResultProps) {
  const result = useQuery(api.messaging.adminChat.listSessions, { searchQuery: text, status: "all", adminStatus: "all", paginationOpts: { numItems: SHOWN, cursor: null } });
  if (result === undefined) return <SearchLoading label="chats" />;
  const chatRows = result.sessions.slice(0, SHOWN);
  return chatRows.length ? (
    <section aria-label="Chats" className="grid">
      <h3 className={headingClass}>Chats</h3>
      {chatRows.map((chat) => {
        const label = chat.visitorName || chat.visitorEmail || chat.visitorPhone || guestLabel(chat.channel);
        return (
          // Only a name is kept on the device: a chat known by its number or email is listed by channel.
          <RecordLink key={chat._id} record={{ kind: "chat", href: `/admin/chats?session=${encodeURIComponent(chat._id)}`, label: chat.visitorName || guestLabel(chat.channel) }} onOpen={onOpen}>
            <MessageCircle aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </RecordLink>
        );
      })}
      {"older" in result && result.older ? <p role="status" className="px-2 text-xs text-sidebar-foreground/70">Older chats are found by whole words and phone numbers, not by parts of a word.</p> : null}
    </section>
  ) : null;
}

function AppointmentResults({ text, onOpen }: ResultProps) {
  const result = useQuery(api.services.admin.searchAppointments, { query: text });
  if (result === undefined) return <SearchLoading label="appointments" />;
  const spaRows = result.results.slice(0, SHOWN);
  return spaRows.length ? (
    <section aria-label="Appointments" className="grid">
      <h3 className={headingClass}>Appointments</h3>
      {spaRows.map((appointment) => (
        <RecordLink key={appointment._id} record={{ kind: "appointment", href: staffCalendarHref({ date: resortTodayIso(appointment.start), appointmentId: appointment._id }), label: appointment.guestName || `Ref ${appointment.confirmationCode.slice(-6)}` }} onOpen={onOpen}>
          <CalendarClock aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{appointment.guestName || `Ref ${appointment.confirmationCode.slice(-6)}`}</span>
          <span className="shrink-0 text-xs text-sidebar-foreground/70">{staffDate(appointment.start)} · {staffTime(appointment.start)}</span>
        </RecordLink>
      ))}
    </section>
  ) : null;
}
