import { useForReach } from "@/components/admin/customers/use-for-today";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { AdminBooking } from '../../lib/admin/booking-types';
import { Check, CircleDashed, Clock, Ban, PlusIcon, XIcon } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { VillaPicker } from "@/components/admin/VillaPicker";
import { EventCalendar, useEventCalendarNavigation } from "@/components/reui/event-calendar/event-calendar";
import { EventCalendarContent } from "@/components/reui/event-calendar/event-calendar-content";
import type {
  CalendarEvent,
  CalendarView,
  EventCalendarProposedUpdate,
  EventCalendarResource,
} from "@/components/reui/event-calendar/event-calendar-types";
import { AdminCalendarHeader, AdminCalendarSearch } from "@/components/admin/AdminCalendarHeader";
import { Button, ButtonLink } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { addDaysIso, nightsBetweenIso } from '@/lib/booking/dates';
import { resortTime24, resortTodayIso } from 'convex/shared/time';
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { errorText } from "@/shared/format/errors";
import { STAFF_CALENDAR_FORMATS, staffDateTime } from "@/shared/format/dates";
import { Toast, useToast } from "@/components/ui/toast";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { hotelPanel } from "@/components/admin/admin-routes";
import { closeAddressPanel } from "@/platform/address-panel";
import { useRecordInAddress } from "@/platform/address-state";
import { useShownDate } from "./use-shown-date";
import { useRouter, useSearchParams } from "@/platform/navigation";
import { useStoredState } from "@/lib/use-stored-state";
import { arrangeColumns, colorMap, mergeColumnOrder } from "@/lib/admin/calendar-colors";
import { DENSITY_CLASS, useCalendarPreferences } from "@/lib/admin/use-calendar-preferences";
import { CalendarCustomize, CalendarLegend, type LegendItem } from "@/components/admin/CalendarCustomize";
import { useTranslations } from "use-intl";
import { cn } from "@/lib/utils";
import { useStaffAccess } from "./staff-access";
import { StripeCaptureReviews } from "./StripeCaptureReviews";
import { StripePaymentIssues } from "./StripePaymentIssues";
import { DidNotArrive } from "./notifications/DidNotArrive";
import { NotifyGuestField } from "./BookingMoneyFields";
import { BookingQuickActions, type QuickAction, type QuickTarget } from "./BookingQuickActions";
import { PartyCount, PartyList, PartySpine } from "./PartyList";
import { partiesOf } from "@/lib/admin/parties";
import { usePhoneRules } from "./use-phone-rules";
import type { AppointmentDraft } from "./NewAppointmentDialog";
import { TodayStrip } from "./TodayStrip";
import { MoreMenu } from "@/components/ui/more-menu";
import type { BookingSheetAction } from "./BookingSheet";
import { useBookingEditQuote } from "./useBookingEditQuote";
import { MovingGuests, newsOfMove, useMovingGuests } from "./villa-move/MovingGuests";
import { bookingEditPrice, reviewedPrice } from "./booking-edit-price";
import type { BlockTarget, NewBlock } from "./DateBlockDialog";
import { useGuestAdded } from "./site-guests/use-guest-added";
import {
  BookingCleanupDialog,
  BookingSheet,
  CancelStayDialog,
  LeavingEarlyDialog,
  DateBlockDialog,
  IcalSourcesDialog,
  NewAppointmentDialog,
  NewBookingDialog,
  OtaRatesDialog,
  RecordPaymentDialog,
  fetchToolDialogs,
  useDeskDialogs,
} from "./hotel-dialogs";
import { useHotelHand } from "./in-hand/hotel-hand";
import { HotelBar } from "./in-hand/HotelBar";
import type { MonthMarks } from "./in-hand/MonthPlace";
import { WhenStay, WhenStayHere, wantStay } from "./in-hand/stay-load";
import { nightUnder } from "./in-hand/stay-scene";
import type { MonthMarkData } from "@/lib/admin/in-hand/stay-month";
import type { Standing } from "@/lib/admin/in-hand/villas";
import { paidOnText } from "./site-guests/paid-on";
import { hasArrived, isAhead, MOST_NIGHTS, nightsText } from "@/lib/admin/in-hand/nights";
import { CALENDAR_KEYS, useCalendarKeys } from "./calendar-keys";
import { useOpenNewFromLink } from "./use-open-from-link";
import type { NewBookingPrefill } from "./NewBookingDialog";
import { StatusBadge } from "./StatusBadge";
import { sourceLabel } from "./labels";
import { formatMoney } from "@/shared/format";
import {
  HOTEL_STATUSES,
  OLDER_STAYS,
  balanceText,
  paidForPreview,
  displayDate,
  stayBalance,
  hotelStatus,
  hotelStatusColor,
  notifyDefault,
  serverTodayIso,
  statusKey,
  stayConflicts,
  type AdminProperty,
} from "./admin-bookings-shared";
import { HOTEL_LIST_DAYS, HOTEL_VIEWS, hotelAsks, hotelDays, hotelView, villaNights } from "./calendar-days";
import { VillaNights } from "./villa-nights/VillaNights";
import { VillaNightsKey } from "./villa-nights/VillaNightsKey";
import { HeldShort } from "./HeldForGuest";
import { StayNightPrices } from "./StayNightPrices";
import {
  buildHotelCalendarEvents,
  isoDate,
  type HotelEventData,
} from "@/lib/admin/booking-calendar-events";
import Link from "@/platform/link";
import { opensInPlace } from "@/platform/href";
import { bookingPath } from "@/components/admin/customers/customer-stays";
import { around, RecordSteps } from "./RecordSteps";

// Stable reference: the calendar rebuilds its settings when this object changes.
// Villas by nights is this calendar's own picture of the calendar's "days"; everywhere else it goes by its saved name, "resource".
const CALENDAR_I18N = { viewNames: { days: () => "Villas", agenda: "List" }, formats: STAFF_CALENDAR_FORMATS };
const calendarView = (view: (typeof HOTEL_VIEWS)[number]): CalendarView => view === "resource" ? "days" : view;
const savedView = (view: CalendarView) => view === "days" ? "resource" : view;
const VIEW_NAMES: Record<(typeof HOTEL_VIEWS)[number], string> = { month: "Month", resource: "Villas", agenda: "List" };

// Until Settings load, fall back to the defaults (afternoon check-in, late-morning check-out).
const DEFAULT_CHECK_IN = "14:00";
const DEFAULT_CHECK_OUT = "11:00";

// Calendar chip payload and ISO/day helpers now live in the pure, tested module alongside the
// event transformation. `EventData` keeps its local name so the rest of the view is unchanged.
type EventData = HotelEventData | MonthMarkData;

/** While a stay is held the others are flat and grey: only the empty places and what is held stand out. */
const HOLDING_EVENT = "bg-[color-mix(in_oklab,var(--color-muted),var(--color-foreground)_9%)]! [&:has([data-empty-place])]:bg-card! [&:has([data-held-place='stays'])]:bg-card! [&:has([data-held-place=''])]:bg-primary! [&:has([data-held-place=''])]:text-primary-foreground! dark:[&:has([data-held-place=''])]:bg-[#f1ede4]! dark:[&:has([data-held-place=''])]:text-[#1c2433]!";

/** What stands on these nights, as the bar says it. */
function standingOf({ data, resourceId, start, end }: CalendarEvent<HotelEventData>): Standing[] {
  if (!data || !resourceId) return [];
  if (data.kind === "booking") return [{ villaId: resourceId, from: data.booking.checkIn, to: data.booking.checkOut, who: data.booking.guestName }];
  const nights = { villaId: resourceId, from: isoDate(start), to: isoDate(end) };
  if (data.kind === "hostBlock") return [{ ...nights, who: null, why: data.block.reason }];
  return [{ ...nights, who: data.closed || data.source === "manual" ? null : data.name ?? sourceLabel(data.source), ...(data.closed ? { why: `closed on ${sourceLabel(data.source)}` } : {}) }];
}
const HOLDING_VIEWS = ["month", "resource"] as const;

type FoundBooking = Pick<AdminBooking, "_id" | "propertyId" | "status" | "checkIn">;
export type Move = { booking: AdminBooking; propertyId: string; checkIn: string; checkOut: string };

/** A dragged or resized booking chip as new villa + dates; null when it isn't a valid stay. */
function proposedMove(update: EventCalendarProposedUpdate<EventData>): Move | null {
  const eventData = update.event.data;
  if (eventData?.kind !== "booking") return null;
  const move = {
    booking: eventData.booking,
    propertyId: update.resourceId ?? eventData.booking.propertyId,
    checkIn: isoDate(update.start),
    checkOut: isoDate(update.end),
  };
  return move.checkOut > move.checkIn ? move : null;
}

function isUnchanged({ booking, propertyId, checkIn, checkOut }: Move) {
  return propertyId === booking.propertyId && checkIn === booking.checkIn && checkOut === booking.checkOut;
}

/** The hotel calendar and today's stays. */
export function AdminBookingsView() {
  return <HotelBookings />;
}

function HotelBookings() {
  const branchId = useAdminBranch().branches.find(branch => branch.key === RESORT_BRANCH_KEY)?.id;
  // View, colours, zoom and villa columns follow the signed-in person.
  const layout = useCalendarPreferences("hotel");
  const prefs = layout.preferences;
  const setView = (next: CalendarView) => layout.update({ view: savedView(next) });
  // Below `sm` the villa filter moves into ⋯ and search folds to an icon.
  const phone = useIsMobile(640);
  // The shown day: in the address, so Back, a refresh and a shared link keep it.
  const shownDay = useShownDate("hotel");
  const date = useMemo(() => new Date(`${shownDay.day}T12:00:00`), [shownDay.day]);
  const chosenView = hotelView(prefs.view, phone);
  const [range, setRange] = useState<ReturnType<typeof hotelDays>>(() => hotelDays(chosenView, phone, shownDay.day));
  const toast = useToast();
  const shown = useMemo(() => ({ from: addDaysIso(range.from, 1), to: addDaysIso(range.to, -1) }), [range]);
  const held = useHotelHand({ toast, shown, showDay: shownDay.show }), { holding, scene } = held;
  // A list has no empty places: while a stay is held it makes way for the villas.
  const view = holding && chosenView === "agenda" ? "resource" : chosenView;
  const [marks, setMarks] = useState<MonthMarks | null>(null);
  const t = useTranslations("Commerce.calendar");
  const [storedVilla, setVilla] = useStoredState(branchId ? `admin.hotel.villa:${branchId}` : "admin.hotel.villa", "all");
  const [showCancelled, setShowCancelled] = useState(false);
  // The open stay is in the address (`?booking=`); its query re-checks access.
  const stay = useRecordInAddress("booking");
  const [asked, setAsked] = useState<{ id: Id<"bookings">; action: BookingSheetAction } | null>(null);
  const agendaBookingTrigger = useRef<HTMLElement | null>(null);
  const [quick, setQuick] = useState<QuickTarget | null>(null);
  const quickOpener = useRef<Element | null>(null);
  const [creating, setCreating] = useState<NewBookingPrefill | null>(null);
  const [blockTarget, setBlockTarget] = useState<BlockTarget | null>(null);
  const [managingCalendars, setManagingCalendars] = useState(false);
  // `?panel=ota-calendars` (the setup checklist's link; Today's adds `&villa=<id>`) opens Calendar links; closing clears it, so
  // Back still returns to where the link was followed.
  const searchParams = useSearchParams();
  const router = useRouter();
  const linkedPanel = hotelPanel(searchParams.get("panel"));
  const calendarsOpen = managingCalendars || linkedPanel === "ota-calendars";
  function closeBooking() {
    setAsked(null);
    stay.close();
  }
  function closeCalendars() {
    setManagingCalendars(false);
    if (!searchParams.has("panel")) return;
    const params = new URLSearchParams(searchParams.toString());
    params.delete("panel");
    params.delete("villa");
    // The calendars panel holds no draft, so this never asks.
    closeAddressPanel(router, params.size ? `/admin/hotel?${params}` : "/admin/hotel", { ignoreBlocker: true });
  }
  const [managingRates, setManagingRates] = useState(false);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const [customising, setCustomising] = useState(false);
  // Villa links, rates and deleting are the manager's, beside "Bookings and check-in".
  const { operations } = useStaffAccess().capabilities;
  const [cleaningUp, setCleaningUp] = useState(false);
  // Errors and "can't drag that" hints replace the drag hint for a few seconds; successes go to the toast.
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const guestAdded = useGuestAdded(toast.show);
  const report = (next: { text: string; error?: boolean }) => (next.error ? setNotice(next) : toast.show(next.text));
  const [moving, setMoving] = useState<Move | null>(null);
  const removeDateBlock = useMutation(api.bookings.calendar.removeDateBlock.removeDateBlock), undoMassage = useMutation(api.services.commands.undoTogether.undoTogether);
  const [stayDialog, setStayDialog] = useState<Extract<QuickAction, { kind: "pay" | "cancel" | "leave" }> | null>(null);
  const [spaDraft, setSpaDraft] = useState<AppointmentDraft | null>(null);

  const picker = useKeptQuery(api.bookings.admin.listCalendarProperties, storedVilla === "all" ? "skip" : {});
  const selectedVilla = picker?.find((property) => property._id === storedVilla);
  // Where a stay fits is shown for every villa; the one that was chosen is what it asks for.
  const villa = holding ? "all" : selectedVilla?._id ?? "all";
  // Wait for the picker to validate a remembered selection before reading its calendar.
  const rangeArgs = selectedVilla && !holding ? { ...range, propertyId: selectedVilla._id } : range;
  const data = useKeptQuery(api.bookings.admin.listForAdmin,
    useForReach(storedVilla !== "all" && picker === undefined ? "skip" : rangeArgs));
  const properties = storedVilla === "all" ? data?.properties : picker;
  const profile = useKeptQuery(api.settings.settings.publicProfile, {});
  const checkInTime = profile?.checkInTime ?? DEFAULT_CHECK_IN;
  const checkOutTime = profile?.checkOutTime ?? DEFAULT_CHECK_OUT;
  const today = resortTodayIso();

  const villaName = (id: string) => properties?.find((p) => p._id === id)?.name ?? "Villa";

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  // Every villa (not just a filtered one) in this person's column order, so a villa keeps its automatic
  // colour and its place whatever the villa filter shows. Colour: the one set on the villa, else automatic.
  const orderedVillas = useMemo(
    () => arrangeColumns((properties ?? []).map((p) => ({ ...p, id: p._id as string })), prefs.columnOrder),
    [properties, prefs.columnOrder],
  );
  const villaColors = useMemo(() => colorMap((properties ?? []).map((p) => ({ id: p._id, color: p.calendarColor }))), [properties]);
  const hiddenVillas = useMemo(() => new Set(prefs.hiddenColumns), [prefs.hiddenColumns]);
  const activeVillas = useMemo(() => orderedVillas.filter((p) => p.status === "active"), [orderedVillas]);
  const resources = useMemo<EventCalendarResource[]>(
    () =>
      orderedVillas
        .filter((p) => (holding ? p.status === "active" : villa === "all" ? !hiddenVillas.has(p._id) : p._id === villa))
        .map((p) => ({ id: p._id, title: p.name, color: villaColors.get(p._id) })),
    [orderedVillas, villa, hiddenVillas, villaColors, holding],
  );

  // Villas under one phone number on overlapping nights: one party. Only from numbers this person was sent.
  const phoneRules = usePhoneRules(data?.bookings);
  const parties = useMemo(() => partiesOf((data?.bookings ?? []).filter((booking) => booking.status !== "cancelled").map((booking) => ({
    id: booking._id, phone: booking.contactHidden ? "" : booking.guestPhone, from: booking.checkIn, to: booking.checkOut, order: booking.createdAt,
  })), phoneRules), [data?.bookings, phoneRules]);
  const familyOf = (id: string, onOpen: (id: Id<"bookings">) => void) => {
    const party = parties.get(id);
    if (!party) return null;
    const members = party.ids.flatMap((memberId) => {
      const member = data?.bookings.find((booking) => booking._id === memberId);
      return member ? [{ id: memberId, name: member.guestName, detail: `${villaName(member.propertyId)} · ${displayDate(member.checkIn)} → ${displayDate(member.checkOut)}`,
        owes: stayBalance(member) > 0 ? `${formatMoney(stayBalance(member), member.currency)} due` : hotelStatus(statusKey(member)).label }] : [];
    });
    return <PartyList party={party} members={members} current={id} onOpen={(memberId) => onOpen(memberId as Id<"bookings">)} />;
  };

  const events = useMemo<CalendarEvent<HotelEventData>[]>(
    () => buildHotelCalendarEvents({ data, villa, showCancelled: showCancelled && !holding, checkInTime, checkOutTime, sourceLabel, colorBy: prefs.colorBy, villaColors }).map(event => {
      const item = event.data;
      const party = item?.kind === "booking" ? parties.get(item.booking._id) : undefined;
      return item?.kind === "booking" ? { ...event, title: `${item.booking.guestName}, ${data?.properties.find(p => p._id === item.booking.propertyId)?.name ?? "Villa"}, ${displayDate(item.booking.checkIn)} to ${displayDate(item.booking.checkOut)}, ${nightsText(item.booking.nights)}, ${paidOnText(item.booking) ?? formatMoney(item.booking.total, item.booking.currency)}, ${hotelStatus(statusKey(item.booking)).label}${party ? `, ${party.index} of ${party.size} under this number` : ""}` } : event;
    }),
    [data, villa, showCancelled, holding, checkInTime, checkOutTime, prefs.colorBy, villaColors, parties],
  );
  const drawn = useMemo<CalendarEvent<EventData>[]>(() => marks && view === "month" ? [...marks.events, ...events] : events, [marks, view, events]);
  const looked = holding || quick !== null, standing = useMemo(() => looked ? events.flatMap(standingOf) : [], [looked, events]);
  const villaLegend: LegendItem[] | null = prefs.colorBy === "resource"
    ? orderedVillas.filter((p) => villa === "all" || p._id === villa).map((p) => ({ id: p._id, label: p.name, color: villaColors.get(p._id)! }))
    : null;

  // The order the sheet's arrows walk: the stays on the calendar behind it, by arrival.
  const stayOrder = useMemo(
    () => events.flatMap((event) => (event.data?.kind === "booking" ? [{ id: event.data.booking._id as string, at: event.data.booking.checkIn }] : []))
      .sort((a, b) => a.at.localeCompare(b.at)).map((one) => one.id),
    [events],
  );

  function openDetails(id: Id<"bookings">, initialAction?: BookingSheetAction) {
    setAsked(initialAction ? { id, action: initialAction } : null);
    stay.open(id);
  }

  function openFromSearch(booking: FoundBooking) {
    if (villa !== "all" && villa !== booking.propertyId) setVilla("all");
    if (booking.status === "cancelled") setShowCancelled(true);
    openDetails(booking._id);
  }

  /** Where a drag may drop: an active villa, no past check-in (unless unchanged), no overlap with held dates. */
  function canMove(move: Move) {
    if (!data || isUnchanged(move)) return true;
    const property = data.properties.find((p) => p._id === move.propertyId);
    if (!property || property.status !== "active") return false;
    if (move.checkIn !== move.booking.checkIn && move.checkIn < today) return false;
    return !stayConflicts(data, move.propertyId, move.checkIn, move.checkOut, move.booking._id);
  }

  /**
   * A dropped stay is in the hand there: nothing is saved yet. The old window stays for a price range, which has terms of
   * its own, for another arrival of a guest who is here already, and for more nights than the bar holds.
   */
  function confirmMove(move: Move) {
    setQuick(null);
    const { booking, propertyId, checkIn, checkOut } = move;
    if (booking.rangeOffer || hasArrived(booking, today) && checkIn !== booking.checkIn || nightsBetweenIso(checkIn, checkOut) > MOST_NIGHTS) setMoving(move);
    else held.take({ kind: "move", booking, to: { villaId: propertyId as Id<"properties">, from: checkIn, to: checkOut } });
  }

  /** Villa for a drag-selected range: the filtered villa, else the first active villa free on those nights. */
  function villaFor(checkIn: string, checkOut: string) {
    if (villa !== "all") return villa;
    const active = (data?.properties ?? []).filter((p) => p.status === "active");
    return (active.find((p) => data && !stayConflicts(data, p._id, checkIn, checkOut)) ?? active[0])?._id;
  }

  function quickAction(action: QuickAction) {
    if (action.kind === "pay" || action.kind === "cancel" || action.kind === "leave") {
      setStayDialog(action);
      return;
    }
    const { booking } = action;
    if (action.kind === "bookSpa") openStaySpa(booking, villaName(booking.propertyId));
    else if (action.kind === "move") held.take({ kind: "move", booking });
    // Its own nights are taken by the stay itself, so the block begins when they leave; a cancelled one has none.
    else setBlockTarget({ kind: "new", propertyId: booking.propertyId, ...(booking.status === "cancelled" ? { start: booking.checkIn, end: booking.checkOut } : { start: booking.checkOut, end: addDaysIso(booking.checkOut, 1) }) });
  }

  /** Said with Undo, which opens all the nights again that were closed in one save. */
  function tellBlocked([first, ...also]: NewBlock[]) {
    const { start, end } = first.expected;
    toast.show(`${also.length ? `${also.length + 1} villas are` : `${villaName(first.expected.propertyId)} is`} blocked ${displayDate(start)} → ${displayDate(end)}.`, { label: "Undo", run: () => removeDateBlock({ ...first, also }) });
  }

  function openStaySpa(booking: AdminBooking, name: string) {
    // Today while the guest is staying, else the first day of the stay.
    const resortToday = serverTodayIso();
    const date = booking.checkIn > resortToday ? booking.checkIn : resortToday;
    setSpaDraft({
      date, undoKey: crypto.randomUUID(),
      stay: {
        bookingId: booking._id, guestName: booking.guestName, guestPhone: booking.guestPhone,
        guestEmail: booking.guestEmail, guestLocale: booking.guestLocale, villaName: name,
      },
    });
  }

  function openQuick(booking: AdminBooking, element: Element) {
    wantStay();
    quickOpener.current = element;
    const { left, top, width, height } = element.getBoundingClientRect();
    setQuick({ booking, rect: { left, top, width, height } });
  }

  /** Focus goes back to the stay before a dialog opens from its card, so that dialog gives it back there too. */
  function closeQuick() {
    // The card goes first: its ⋯ menu would take the focus back.
    flushSync(() => setQuick(null));
    if (quickOpener.current instanceof HTMLElement) quickOpener.current.focus({ preventScroll: true });
    quickOpener.current = null;
  }

  /** Starts a stay in the bar, at the nights that were tapped or drawn. */
  function openNew(checkIn: string, checkOut: string, propertyId?: string) {
    setQuick(null);
    const nights = nightsBetweenIso(checkIn, checkOut), asked = propertyId ?? selectedVilla?._id;
    if (nights > MOST_NIGHTS) setCreating({ propertyId: asked ?? villaFor(checkIn, checkOut), checkIn, checkOut });
    else held.take({ kind: "new", at: { from: checkIn, ...(asked ? { villaId: asked as Id<"properties"> } : {}) }, stay: { nights } });
  }
  const startNew = () => {
    if (holding) return;
    setQuick(null);
    held.take({ kind: "new", stay: selectedVilla ? { villaId: selectedVilla._id } : undefined });
  };
  useOpenNewFromLink(Boolean(data), startNew);
  useCalendarKeys(data && startNew, toast);
  useDeskDialogs(Boolean(data));
  const openStay = stay.id as Id<"bookings"> | null;
  // A link that brings a stay without a day goes to the stay's own, once it is read (the sheet asks the same).
  const reachArgs = useForReach(stay.byLink && openStay && !shownDay.linked ? { bookingId: openStay } : "skip");
  const linkedStay = useQuery(api.bookings.admin.getForAdmin, reachArgs);
  const wentTo = useRef<string>(undefined);
  const { show: showDay } = shownDay;
  useEffect(() => {
    if (!linkedStay || wentTo.current === linkedStay._id) return;
    wentTo.current = linkedStay._id;
    showDay(linkedStay.checkIn);
  }, [linkedStay, showDay]);

  return (
    // Month rows grow with their stays; the page carries the full month.
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-3 py-4 sm:px-6">
      <StripeCaptureReviews />
      <StripePaymentIssues />
      <DidNotArrive />
      <TodayStrip villaName={villaName} oneVilla={villa !== "all"} onOpen={openQuick} say={toast.show} />

      {phone && villa !== "all" ? <Button variant="outline" onClick={() => setVilla("all")} aria-label={`Showing ${villaName(villa)} only. Show all villas`}>{villaName(villa)}<XIcon aria-hidden className="size-4" /></Button> : null}
      {/* On a phone the calendar runs edge to edge, not in a card. */}
      <Card
        ref={held.card} data-bar={holding || undefined}
        // A mouse on a place or a stay leaves the focus where it is, so Enter keeps meaning the button in the bar.
        onMouseDown={holding ? (event) => { if ((event.target as Element).closest("[data-slot=event-calendar-event]")) event.preventDefault(); } : undefined}
        className="max-md:data-bar:mb-(--in-hand-bar) scroll-mt-(--admin-top) max-sm:-mx-3 max-sm:-mb-4 max-sm:rounded-none max-sm:border-x-0 max-sm:shadow-none flex min-h-0 flex-1 flex-col overflow-hidden md:data-bar:overflow-clip [&_*]:border-border"
      >
        <EventCalendar<EventData>
          events={drawn}
          view={calendarView(view)}
          onViewChange={setView}
          date={date}
          onDateChange={(next) => shownDay.show(isoDate(next))}
          views={(holding ? HOLDING_VIEWS : HOTEL_VIEWS).map(calendarView)}
          dayCount={villaNights(phone)}
          resources={resources}
          fixedWeeks={false}
          agendaDayCount={HOTEL_LIST_DAYS}
          renderEvent={({ occurrence, segment }) => {
            const item = occurrence.event.data;
            if (item?.kind === "place") return <WhenStay store={scene}>{({ MonthPlace }) => <MonthPlace store={scene} mark={item.mark} starts={segment.isStart} />}</WhenStay>;
            if (item?.kind !== "booking") return <span className="w-full truncate bg-[repeating-linear-gradient(135deg,transparent_0_7px,color-mix(in_oklab,var(--color-foreground)_12%,transparent)_7px_8px)] text-xs">{occurrence.event.title}</span>;
            const b = item.booking;
            const status = statusKey(b);
            const Icon = status === "paid" ? Check : status === "cancelled" ? Ban : status === "pending" ? CircleDashed : Clock;
            const party = parties.get(b._id);
            return <span className={`flex w-full min-w-0 items-start gap-1.5 ${status === "cancelled" ? "line-through" : ""} ${party ? "ps-1" : ""}`}>
              {party ? <PartySpine party={party} /> : null}
              <Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
              <span className="grid min-w-0 text-xs leading-4">
                <span className="flex min-w-0 items-center gap-1"><span className="truncate font-medium">{b.guestName}</span>{party ? <PartyCount party={party} /> : null}</span>
                <span className="truncate font-normal">{villaName(b.propertyId)}</span>
                {b.heldUntil ? <span className="truncate font-normal"><HeldShort until={b.heldUntil} payingUntil={b.payingUntil} /></span> : null}
              </span>
              {status === "pending" ? <span aria-hidden className="absolute inset-0 rounded-[inherit] border border-dashed border-current" /> : null}
            </span>;
          }}
          renderAgendaEvent={({ occurrence, segment }) => {
            const item = occurrence.event.data;
            if (item?.kind !== "booking") return <span className="text-sm">{occurrence.event.title}</span>;
            const b = item.booking;
            const day = isoDate(segment.day);
            const phase = day === b.checkIn ? "Arrives" : day === b.checkOut ? "Leaves" : "In house";
            const status = statusKey(b);
            const party = parties.get(b._id);
            return <span className={`flex w-full min-w-0 items-center justify-between gap-2 sm:gap-3 ${party ? "ps-1.5" : ""}`}>
              {party ? <PartySpine party={party} /> : null}
              <span className="grid min-w-0 gap-0.5 text-left sm:gap-1">
                <span className="flex min-w-0 items-center gap-1.5"><span className="truncate text-[15px] font-medium">{b.guestName}</span>{party ? <PartyCount party={party} /> : null}</span>
                <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"><span className="truncate">{villaName(b.propertyId)}</span><span className="shrink-0">· {phase}</span></span>
                <span className="text-xs text-muted-foreground">{displayDate(b.checkIn)} → {displayDate(b.checkOut)}</span>
                {b.heldUntil ? <span className="text-xs font-medium"><HeldShort until={b.heldUntil} payingUntil={b.payingUntil} /></span> : null}
              </span>
              <span className="grid max-w-[49%] grid-cols-[auto] justify-items-end gap-0.5 text-right sm:max-w-none sm:gap-1">
                {stayBalance(b) > 0 ? <span className="money font-sans text-[15px] font-medium tabular-nums wrap-anywhere">{formatMoney(stayBalance(b), b.currency)} due</span> : null}
                <StatusBadge {...hotelStatus(status)} />
              </span>
            </span>;
          }}
          renderNoEvents={() => <div className="grid justify-items-center gap-3"><p className="text-sm text-muted-foreground">No stays in this period.</p><Button onClick={startNew} disabled={!data}>New booking</Button></div>}
          dayStartHour={8}
          dayEndHour={20}
          interval={60}
          i18n={CALENDAR_I18N}
          interactions={{ drag: !holding, resize: !holding, selectSlot: !holding }}
          canSelectSlot={(slot) => isoDate(slot.start) >= today && !(slot.resourceId && data && stayConflicts(data, slot.resourceId, isoDate(slot.start), isoDate(slot.end)))}
          onSelectSlot={(slot) => {
            const checkIn = isoDate(slot.start);
            if (checkIn < today) return;
            const end = slot.allDay ? isoDate(slot.end) : "";
            openNew(checkIn, end > checkIn ? end : addDaysIso(checkIn, 1), slot.resourceId);
          }}
          onSlotClick={(slot) => {
            // The tap that dismisses a booking's quick actions only closes them; it never starts a booking underneath.
            if (quick) {
              setQuick(null);
              return;
            }
            // In the Villas view a click on an empty night starts a one-night booking there.
            const checkIn = isoDate(slot.date);
            if (holding) {
              scene.get()?.tap(slot.resourceId ?? null, checkIn);
              return;
            }
            if (slot.view === "month" && checkIn >= today) openNew(checkIn, addDaysIso(checkIn, 1));
            if (slot.view === "resource" && slot.allDay && slot.resourceId && checkIn >= today) {
              openNew(checkIn, addDaysIso(checkIn, 1), slot.resourceId);
            }
          }}
          canDropEvent={(update) => {
            const move = proposedMove(update);
            return move !== null && canMove(move);
          }}
          onEventUpdate={(update) => {
            // Never apply locally: confirm first, then the server result flows back through the query.
            const move = proposedMove(update);
            if (move && !isUnchanged(move) && canMove(move)) confirmMove(move);
            return false;
          }}
          onDragBlocked={(occurrence) =>
            setNotice({
              text:
                occurrence.event.data?.kind === "booking"
                  ? "Cancelled and refunded bookings can't be moved."
                  : "Blocks can't be dragged. Click one to edit it.",
            })
          }
          onEventClick={(occurrence, event) => {
            const eventData = occurrence.event.data;
            if (eventData?.kind === "place" || holding) {
              // Selecting it would move the calendar's focus.
              event.preventDefault();
              event.stopPropagation();
              const now = scene.get(), under = nightUnder(event);
              if (eventData?.kind !== "place") now?.tap(under ? under.villaId : occurrence.event.resourceId ?? null, under?.day ?? isoDate(occurrence.event.start));
              else if (!eventData.mark.held) now?.take(eventData.mark, event.detail === 0);
              return;
            }
            if (eventData?.kind === "booking") {
              if (phone && view === "agenda") {
                const trigger = event.currentTarget;
                agendaBookingTrigger.current = trigger instanceof HTMLElement ? trigger : null;
                openDetails(eventData.booking._id);
                return;
              }
              const chip =
                (event.target as HTMLElement).closest("[data-slot=event-calendar-event]") ?? (event.currentTarget as HTMLElement);
              openQuick(eventData.booking, chip);
            } else if (eventData?.kind === "hostBlock") setBlockTarget({ kind: "host", block: eventData.block });
            else if (eventData?.kind === "otaBlock") setBlockTarget({ ...eventData, kind: "ota" });
          }}
          onEventDoubleClick={(occurrence) => {
            const eventData = occurrence.event.data;
            if (eventData?.kind === "booking" && !holding) {
              setQuick(null);
              openDetails(eventData.booking._id);
            }
          }}
          onRangeChange={({ range: visible, view: shown }) => setRange(hotelAsks(hotelView(savedView(shown), phone), visible.start, visible.end))}
          classNames={{
            event: holding ? HOLDING_EVENT : undefined,
            agendaItem: "max-sm:px-2 max-sm:py-1",
            monthCellFooter: "absolute left-0 top-1 justify-start pb-0",
            monthDayNumber: "text-[13px] tabular-nums in-data-[outside=true]:text-muted-foreground",
            monthCellContent: "pt-7",
            monthBarOverlay: "pt-7",
            moreIndicator: "mt-auto h-6 pointer-coarse:h-11 w-fit max-w-full shrink-0 rounded-full bg-muted px-2 text-xs",
          }}
          loading={data === undefined}
          scrollMode={view === "month" || (phone && view === "agenda") ? "page" : "contained"}
          className={cn(
            DENSITY_CLASS[prefs.density],
            view === "month" || (phone && view === "agenda")
              ? "[--ec-month-bar-h:2.375rem] w-full"
              : view === "resource" ? cn("max-h-[max(24rem,calc(100dvh-13rem))] w-full", holding && "max-md:max-h-[max(18rem,calc(100dvh-var(--admin-tab-bar,0px)-var(--in-hand-bar,14rem)-var(--strip,0px)))]")
              : "[--ec-month-bar-h:2.375rem] h-[calc(100dvh-16rem)] xl:group-has-[[data-hotel-pages]]/sidebar-wrapper:h-[calc(100dvh-13rem)] min-h-96 w-full",
          )}
        >
          {holding ? <AdminCalendarHeader bare layoutLoading={!layout.ready} /> : <AdminCalendarHeader compact layoutLoading={!layout.ready} primaryAction={<Button size="sm" className="max-sm:w-11 max-sm:px-0" aria-label="New booking" aria-keyshortcuts="N" title="New booking · N" disabled={!data} onPointerEnter={wantStay} onPointerDown={held.ahead} onFocus={wantStay} onClick={startNew}><PlusIcon aria-hidden className="size-4" /><span className="hidden sm:inline">New booking</span></Button>}>
            <GuestSearch properties={properties ?? []} onPick={openFromSearch} />
            {phone ? null : (
              <VillaPicker
                properties={properties ?? []} value={villa} onChange={setVilla}
                includeAll compact disabled={!properties}
                className="w-36 bg-transparent"
              />
            )}
            {data === undefined ? phone ? <span role="status" className="sr-only">Loading bookings</span> : <Spinner label="Loading bookings" /> : null}
            <div className="ms-auto flex items-center gap-1">
              <CalendarCustomize
                menu={phone ? { open: customising, onOpenChange: setCustomising, button: toolsTrigger } : undefined}
                colorBy={prefs.colorBy}
                colorByOptions={[{ value: "status", label: t("status") }, { value: "resource", label: t("villa") }]}
                onColorBy={(colorBy) => layout.update({ colorBy })}
                density={prefs.density}
                onDensity={(density) => layout.update({ density })}
                legend={villaLegend ?? HOTEL_STATUSES.filter((key) => key !== "hostBlock" && key !== "otaBlock").map((key) => ({ id: key, label: hotelStatus(key).label, color: hotelStatusColor(key) }))}
                columns={orderedVillas.map((p) => ({ id: p._id, label: p.name, color: villaColors.get(p._id)! }))}
                columnsTitle={t("villaColumns")}
                hidden={hiddenVillas}
                onColumns={(next) => layout.update(next.columnOrder ? { columnOrder: mergeColumnOrder(prefs.columnOrder, next.columnOrder) } : next)}
                lockedVisible={villa !== "all" ? new Set([villa]) : undefined}
                lockedNote={t("filteredColumns")}
                disabled={!layout.ready}
                onReset={layout.reset}
                customised={layout.customised}
                error={layout.error}
              />
              <MoreMenu
                label="More calendar tools"
                note={CALENDAR_KEYS}
                buttonRef={toolsTrigger}
                disabled={!properties}
                onOpen={operations ? fetchToolDialogs : undefined}
                items={[
                  ...(phone
                    ? [
                        ...HOTEL_VIEWS.map((option) => ({ group: "View", label: VIEW_NAMES[option], checked: view === option, disabled: !layout.ready, onSelect: () => setView(option) })),
                        { group: "Villa", label: "All villas", checked: villa === "all", onSelect: () => setVilla("all") },
                        ...(properties ?? []).map((p) => ({ group: "Villa", label: p.name, checked: villa === p._id, onSelect: () => setVilla(p._id) })),
                      ]
                    : []),
                  { group: "View", label: "Show cancelled", checked: showCancelled, onSelect: () => setShowCancelled((value) => !value) },
                  { group: "View", label: t("customise"), hidden: !phone, disabled: !layout.ready, onSelect: () => setCustomising(true) },
                  { group: "Add", label: "New booking, all fields", description: "Paste a booking, coupon, past stay.", onSelect: () => setCreating({ propertyId: villa !== "all" ? villa : undefined }) },
                  { group: "Add", label: "Block dates", onSelect: () => setBlockTarget({ kind: "new", propertyId: villa !== "all" ? villa : undefined }) },
                  { group: "Channels", label: "Calendar links", hidden: !operations, onSelect: () => setManagingCalendars(true) },
                  { group: "Channels", label: "OTA rates", hidden: !operations, onSelect: () => setManagingRates(true) },
                  { group: "Maintenance", label: "Clean up old bookings…", hidden: !operations, description: "Review eligible bookings before deleting.", onSelect: () => setCleaningUp(true) },
                ]}
              />
            </div>
          </AdminCalendarHeader>}
          {holding && view === "month" ? <>
            <WhenStay store={scene}>{({ MonthPlaces }) => <MonthPlaces store={scene} shown={shown} onMarks={setMarks} />}</WhenStay>
            {marks?.more ? <p role="status" className="border-b border-border px-4 py-2 text-sm text-muted-foreground">{marks.more === 1 ? "One more villa has" : `${marks.more} more villas have`} a free place. Villas shows them all.</p> : null}
          </> : null}
          {data && data.properties.length === 0 ? (
            <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/40 px-4 py-3 text-sm">
              <p className="min-w-0 flex-1 text-muted-foreground">No villas yet. Add one to start taking bookings.</p>
              <ButtonLink href="/admin/properties" size="sm">
                Add a villa
              </ButtonLink>
            </div>
          ) : null}
          {data && !data.complete ? (
            <Alert variant="destructive" layout="strip">
              <AlertDescription>
                Some bookings or blocks may be missing here: a villa has more records around these dates than one load
                can check. Try a shorter view, or search for the guest.
              </AlertDescription>
            </Alert>
          ) : null}
          <EventCalendarContent>
            {view === "resource" ? (
              <VillaNights data={data} asked={range} events={events} villas={resources} today={today} phone={phone} parties={parties} hand={holding ? scene : undefined} />
            ) : undefined}
          </EventCalendarContent>
        </EventCalendar>
        <HotelBar
          held={held} villas={orderedVillas} shown={shown} standing={standing} holdMinutes={profile?.guestPolicy.newStayHoldMinutes} onDay={shownDay.show} onForm={setCreating}
          onBlock={(place) => setBlockTarget({ kind: "new", ...(place ? { propertyId: place.villaId, start: place.from, end: place.to } : {}) })}
          onWindow={(booking, { villaId, from, to }) => setMoving({ booking, propertyId: villaId, checkIn: from, checkOut: to })}
          onSavedIn={(id) => { if (storedVilla !== "all" && storedVilla !== id) setVilla("all"); }}
        />
        {holding ? null : <><details className="border-t px-4 py-2 text-xs sm:hidden">
          <summary className="min-h-9 cursor-pointer content-center">Key</summary>
          {view === "resource" ? <VillaNightsKey cancelled={showCancelled} /> : <HotelLegend villas={villaLegend} />}
        </details>
        {view !== "agenda" ? <div className="hidden border-t px-4 py-3 sm:block">{view === "resource" ? <VillaNightsKey cancelled={showCancelled} /> : <HotelLegend villas={villaLegend} />}</div> : null}
        <span role="status" className={notice ? `block px-4 py-2 text-xs ${notice.error ? "text-destructive" : "text-muted-foreground"}` : "sr-only"}>
          {notice?.text}
        </span>
        {!notice && view !== "agenda" ? <p className="hidden px-4 pb-2 text-xs text-muted-foreground pointer-fine:sm:block">Drag across days to book or block · drag a booking to move it, or its edge to change dates</p> : null}
        </>}
      </Card>

      {openStay ? <BookingSheet
        party={familyOf(openStay, (id) => openDetails(id))}
        bookingId={openStay}
        initialAction={asked?.id === openStay ? asked.action : undefined}
        properties={properties ?? []}
        steps={<RecordSteps what="stay"
          onPrevious={around(stayOrder, openStay).previous ? () => stay.open(around(stayOrder, openStay).previous!) : undefined}
          onNext={around(stayOrder, openStay).next ? () => stay.open(around(stayOrder, openStay).next!) : undefined} />}
        onClose={closeBooking}
        onCloseAutoFocus={(event) => {
          const trigger = agendaBookingTrigger.current;
          agendaBookingTrigger.current = null;
          if (!trigger?.isConnected) return;
          event.preventDefault();
          trigger.focus({ preventScroll: true });
        }}
        onBookSpa={(booking) => {
          closeBooking();
          openStaySpa(booking, booking.propertyName);
        }}
        onAnotherVilla={({ checkIn, checkOut, guestName, guestPhone, guestEmail, guestLocale, heardFrom, bookedThrough, agentName }) => {
          closeBooking();
          setCreating({ checkIn, checkOut, guestName, guestPhone, guestEmail, guestLocale, heardFrom: heardFrom ?? undefined, bookedThrough: bookedThrough ?? undefined, agentName: agentName ?? undefined, another: true });
        }}
      /> : null}
      {quick ? (
        <BookingQuickActions
          key={quick.booking._id}
          target={quick}
          villaName={villaName(quick.booking.propertyId)}
          onClose={closeQuick}
          onOpenDetails={() => openDetails(quick.booking._id)}
          onAction={quickAction}
          onNotice={report}
          night={isAhead(quick.booking, today) && !quick.booking.rangeOffer ? (
            <WhenStayHere>{({ MoreNight }) => (
              <MoreNight
                booking={quick.booking} villas={activeVillas} standing={standing} today={today}
                onHold={(to) => { closeQuick(); held.take({ kind: "move", booking: quick.booking, to }); }}
                onSaved={({ key, day, message, undo }) => { closeQuick(); held.told(message, undo ? key : undefined, day); }}
              />
            )}</WhenStayHere>
          ) : null}
        >
          {familyOf(quick.booking._id, (id) => { setQuick(null); openDetails(id); })}
        </BookingQuickActions>
      ) : null}
      {stayDialog?.kind === "pay" ? (
        <RecordPaymentDialog
          booking={stayDialog.booking}
          owed={stayDialog.booking.money.owed}
          onClose={(done) => {
            const name = stayDialog.booking.guestName;
            setStayDialog(null);
            if (done) toast.show(`${name}: ${done}`);
          }}
        />
      ) : null}
      {stayDialog?.kind === "cancel" ? (
        <CancelStayDialog
          booking={stayDialog.booking} onClose={() => setStayDialog(null)}
          onSaved={({ kept, undo }) => held.told(`${stayDialog.booking.guestName}’s stay is cancelled.${kept > 0 ? ` ${formatMoney(kept, stayDialog.booking.currency)} is kept.` : ""}`, undo)}
        />
      ) : null}
      {stayDialog?.kind === "leave" ? (
        <LeavingEarlyDialog
          booking={stayDialog.booking} properties={properties ?? []} onClose={() => setStayDialog(null)}
          onSaved={({ checkOut, total, undo }) => held.told(`${stayDialog.booking.guestName} leaves on ${displayDate(checkOut)}. The stay is ${formatMoney(total, stayDialog.booking.currency)} now.`, undo)}
        />
      ) : null}
      {spaDraft ? (
        <NewAppointmentDialog
          draft={spaDraft}
          services={[]}
          staff={[]}
          onClose={() => setSpaDraft(null)}
          onCreated={(_id, start, { guestName, someoneElseFree, serviceId, durationMin }) => {
            const { stay, undoKey } = spaDraft, undo = undoKey ? { label: "Undo", run: () => undoMassage({ key: undoKey }) } : undefined;
            setSpaDraft(null);
            // Offered while another therapist is free then. It opens the form again; nothing is booked by itself.
            const next = stay && someoneElseFree ? {
              label: `Add another person · ${resortTime24(start)}`,
              run: () => setSpaDraft({ date: resortTodayIso(start), start, stay, undoKey: crypto.randomUUID(), another: { serviceId, durationMin, guestPhone: stay.guestPhone, guestEmail: stay.guestEmail, guestLocale: stay.guestLocale } }),
              also: undo,
            } : undo;
            toast.show(`${guestName || "Guest"}: spa booked for ${staffDateTime(start)}, added to the balance due.`, next);
          }}
        />
      ) : null}
      {properties && blockTarget ? (
        <DateBlockDialog target={blockTarget} properties={properties} onClose={() => setBlockTarget(null)} onBlocked={tellBlocked} onGuestAdded={guestAdded} />
      ) : null}
      {properties && calendarsOpen ? (
        <IcalSourcesDialog open onClose={closeCalendars} properties={properties} villa={linkedPanel ? searchParams.get("villa") : null} />
      ) : null}
      {properties && managingRates ? (
        <OtaRatesDialog open onClose={() => setManagingRates(false)} properties={properties} />
      ) : null}
      {properties && cleaningUp ? <BookingCleanupDialog
        properties={properties}
        onClose={() => setCleaningUp(false)}
        onCloseAutoFocus={event => {
          if (!toolsTrigger.current) return;
          event.preventDefault();
          toolsTrigger.current.focus();
        }}
      /> : null}
      {properties && moving ? (
        <MoveBookingDialog
          key={`${moving.booking._id}:${moving.propertyId}:${moving.checkIn}:${moving.checkOut}`}
          move={moving}
          properties={properties}
          onClose={() => setMoving(null)}
          onMoved={(text) => {
            setMoving(null);
            toast.show(text);
          }}
          onOpenBooking={(id) => {
            setMoving(null);
            openDetails(id);
          }}
        />
      ) : null}
      {properties && creating ? (
        <NewBookingDialog
          // Archived villas are offered only for past stays, inside the dialog; drafts never.
          properties={properties.filter((p) => p.status !== "draft")}
          prefill={creating}
          onClose={() => setCreating(null)}
          onCreated={(id) => {
            setCreating(null);
            held.close();
            openDetails(id, "created");
          }}
          onBlockInstead={(target) => {
            setCreating(null);
            held.close();
            setBlockTarget({ kind: "new", ...target });
          }}
        />
      ) : null}
      {held.justSaved ? <div aria-hidden className="fixed inset-0 z-[70]" /> : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} style={{ bottom: "calc(var(--admin-tab-bar, 0px) + var(--in-hand-bar, 0px) + 1rem)" }} />
    </div>
  );
}

function HotelLegend({ villas }: { villas: LegendItem[] | null }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
      {villas ? <CalendarLegend items={villas} className="contents" /> : null}
      {HOTEL_STATUSES.filter((key) => !villas || key === "hostBlock" || key === "otaBlock").map((key) => {
        const Icon = key === "paid" ? Check : key === "cancelled" ? Ban : key === "pending" ? CircleDashed : Clock;
        return <span key={key} className="flex items-center gap-1.5">
          {key === "hostBlock" || key === "otaBlock" ? <span aria-hidden className="size-3 rounded-sm bg-muted bg-[repeating-linear-gradient(135deg,transparent_0_3px,color-mix(in_oklab,var(--color-foreground)_20%,transparent)_3px_4px)]" /> : <Icon aria-hidden className="size-3.5" style={{ color: hotelStatusColor(key) }} />}
          {key === "pending" ? "Pending · dashed border" : key === "confirmed" ? "Confirmed · balance due" : hotelStatus(key).label}
        </span>;
      })}
    </div>
  );
}

const CUSTOM_PRICE_REFUSAL = /custom price/i;
const MOVE_QUOTE_REFUSAL = /price changed|dates are (?:no longer available|blocked)|too many (?:bookings|availability records)/i;

/** Reviews the dropped target against a specific live booking revision before moving it. */
export function MoveBookingDialog({
  move,
  properties,
  onClose,
  onMoved,
  onOpenBooking,
}: {
  move: Move;
  properties: AdminProperty[];
  onClose: () => void;
  onMoved: (notice: string) => void;
  onOpenBooking: (bookingId: Id<"bookings">) => void;
}) {
  const { propertyId, checkIn, checkOut } = move;
  const editBooking = useMutation(api.bookings.commands.editBooking.editBooking);
  const detail = useQuery(api.bookings.admin.getForAdmin, useForReach({ bookingId: move.booking._id }));
  const [reviewedRevision, setReviewedRevision] = useState(move.booking.revision);
  const [refreshKey, setRefreshKey] = useState<string>();
  const booking = detail ?? move.booking;
  const [notifyChoice, setNotifyChoice] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const property = properties.find((p) => p._id === propertyId);
  const fromVilla = properties.find((p) => p._id === booking.propertyId)?.name ?? "Villa";
  const nights = nightsBetweenIso(checkIn, checkOut);
  const customPrice = detail?.priceOverride ?? null;
  const changedMeanwhile = detail ? detail.revision !== reviewedRevision : false;
  const quote = useBookingEditQuote(
    detail && property && !customPrice && !changedMeanwhile
      ? { bookingId: booking._id, propertySlug: property.slug, checkIn, checkOut, guests: booking.guests, revision: reviewedRevision, refreshKey }
      : null,
  );
  const price = bookingEditPrice({ current: booking, quote });
  const moving = useMovingGuests(quote);
  const revisedRange = quote.status === "ready" ? quote.quote.rangeOffer : undefined;
  const expectedPrice = reviewedPrice(price);
  const newTotal = expectedPrice?.total ?? booking.total;
  const currency = expectedPrice?.currency ?? booking.currency;
  const difference = currency === booking.currency ? newTotal - booking.total : null;
  const paid = paidForPreview(booking);
  const balance = paid !== undefined && currency === booking.currency ? balanceText(newTotal, booking, booking.currency) : null;
  const notify = notifyChoice ?? notifyDefault({ checkIn, guestEmailsOff: detail?.guestEmailsOff });
  const customRefused = CUSTOM_PRICE_REFUSAL.test(error);
  const staleSave = /booking changed/i.test(error);
  const needsFreshQuote = MOVE_QUOTE_REFUSAL.test(error);
  const ready = !needsFreshQuote && !staleSave && detail !== undefined && detail !== null && !customPrice && !changedMeanwhile && Boolean(property) && Boolean(expectedPrice) && !moving.blocked;

  async function save() {
    if (!ready || !expectedPrice || saving) return;
    setSaving(true);
    setError("");
    try {
      await editBooking({
        bookingId: booking._id,
        expectedRevision: booking.revision,
        propertyId: propertyId as Id<"properties">,
        checkIn,
        checkOut,
        guests: booking.guests,
        guestName: booking.guestName,
        guestPhone: booking.guestPhone,
        guestEmail: booking.guestEmail,
        notifyGuest: notify,
        expectedPrice,
        ...moving.args,
        ...(revisedRange ? { expectedRangeVersion: revisedRange.version } : {}),
      });
      onMoved(`${booking.guestName}: moved to ${propertyId !== booking.propertyId && property ? `${property.name}, ` : ""}${displayDate(checkIn)} → ${displayDate(checkOut)}.`);
    } catch (err) {
      setError(errorText(err, "Could not move the booking."));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open || saving ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`Move ${booking.guestName}'s booking?`}</DialogTitle>
          <DialogDescription>
            {propertyId !== booking.propertyId ? `${fromVilla} → ${property?.name ?? "Villa"}` : (property?.name ?? fromVilla)} ·{" "}
            {displayDate(checkIn)} → {displayDate(checkOut)} · {nights} {nights === 1 ? "night" : "nights"}
          </DialogDescription>
        </DialogHeader>
        {detail === undefined ? (
          <Spinner label="Loading the booking" />
        ) : detail === null ? (
          <p role="alert" className="text-sm text-destructive">This booking no longer exists.</p>
        ) : customPrice ? (
          <div className="grid gap-1 rounded-lg border border-border bg-muted/40 p-3 text-sm">
            <p className="font-medium">
              This stay has a custom price of {formatMoney(customPrice.total, booking.currency)}: {customPrice.reason}
            </p>
            <p className="text-muted-foreground">
              Moving it needs the price for the new dates, so it isn’t moved here. Open the booking and use Edit to set
              the new price, or return it to the villa rate.
            </p>
          </div>
        ) : changedMeanwhile ? (
          <p role="alert" className="text-sm text-destructive">
            The booking changed. Current dates are {displayDate(booking.checkIn)} → {displayDate(booking.checkOut)}.
          </p>
        ) : !property ? (
          <p role="alert" className="text-sm text-destructive">The target villa is no longer available.</p>
        ) : needsFreshQuote ? null : price.kind === "loading" || price.kind === "idle" ? (
          <Spinner label="Checking the price" />
        ) : price.kind === "error" ? (
          <p role="alert" className="text-sm text-destructive">{price.message}</p>
        ) : (
          <div className="grid gap-3 text-sm">
            <div className="rounded-lg border border-border bg-muted/40 p-3">
              {revisedRange ? <>
                <StayRangeSummary offer={revisedRange} />
                {paid !== undefined ? <p className="text-muted-foreground">Retained payment credit {formatMoney(paid, currency)}.</p> : null}
              </> : <>
              <p className="font-medium">
                New total {formatMoney(newTotal, currency)}{" "}
                <span className="font-normal text-muted-foreground">
                  (was {formatMoney(booking.total, booking.currency)}
                  {difference === null ? "" : `, ${difference === 0 ? "no change" : `${difference > 0 ? "+" : "−"}${formatMoney(Math.abs(difference), booking.currency)}`}`})
                </span>
              </p>
              {price.kind === "changed" && price.note ? <p className="text-muted-foreground">{price.note}</p> : null}
              {quote.status === "ready" ? <StayNightPrices nights={quote.quote.nights} currency={currency} /> : null}
              {propertyId !== booking.propertyId ? <p className="text-muted-foreground">Every night at {property.name}’s rate now.</p> : null}
              {paid !== undefined && currency === booking.currency ? (
                <p className="text-muted-foreground">
                  Guest paid {formatMoney(paid, booking.currency)}.{" "}
                  {balance ? <span className={`font-medium ${balance.tone}`}>{balance.text}</span> : "Fully paid."}
                </p>
              ) : null}
              </>}
            </div>
            <MovingGuests id="move-guests" moving={moving} villa={property.name} disabled={saving} />
            <NotifyGuestField id="move-notify" guestEmail={booking.guestEmail} hidden={booking.contactHidden} checked={notify} onChange={setNotifyChoice} action={newsOfMove(propertyId !== booking.propertyId, checkIn !== booking.checkIn || checkOut !== booking.checkOut)} news={{ bookingId: booking._id, message: "changed" }} />
          </div>
        )}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Keep dates
          </Button>
          {changedMeanwhile && detail ? (
            <Button type="button" disabled={saving} onClick={() => {
              setReviewedRevision(detail.revision);
              setNotifyChoice(null);
              setError("");
            }}>
              Review latest booking
            </Button>
          ) : customPrice || customRefused ? (
            <Button type="button" onClick={() => onOpenBooking(booking._id)} disabled={saving}>
              Open booking
            </Button>
          ) : needsFreshQuote ? (
            <Button type="button" onClick={() => {
              setRefreshKey(crypto.randomUUID());
              setError("");
            }}>
              Refresh quote
            </Button>
          ) : (
            <Button type="button" onClick={() => void save()} disabled={!ready || saving}>
              {saving ? <Spinner className="text-current" /> : null}
              {error ? "Try again" : "Move booking"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Finds a booking by guest name, phone, email or confirmation code and jumps the calendar to it. */
export function GuestSearch({ properties, onPick }: { properties: AdminProperty[]; onPick: (booking: FoundBooking) => void }) {
  const { goTo } = useEventCalendarNavigation();
  const [text, setText] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);
  const active = query.length >= 2 && text.trim() === query;
  const results = useQuery(api.bookings.admin.findStays, useForReach(active ? { query } : "skip"));
  const today = resortTodayIso();
  const shown = results?.stays;
  const upcoming = shown?.filter((row) => row.checkOut >= today).sort((a, b) => {
    if (a.checkIn <= today && b.checkIn <= today) return b.checkIn.localeCompare(a.checkIn);
    return a.checkIn.localeCompare(b.checkIn);
  });
  const past = shown?.filter((row) => row.checkOut < today).sort((a, b) => b.checkOut.localeCompare(a.checkOut));
  const villaName = (id: string) => properties.find((p) => p._id === id)?.name ?? "Villa";
  return (
    <AdminCalendarSearch label="Search bookings" placeholder="Guest, phone or code" value={text} onChange={setText} open={searchOpen} onOpenChange={setSearchOpen}>
      {active ? (
        <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-80 min-w-72 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
          {results === undefined ? (
            <p role="status" className="px-3 py-2 text-sm text-muted-foreground">Searching…</p>
          ) : results.stays.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">No bookings found.</p>
          ) : (
            ([["Current or upcoming", upcoming], ["Past", past]] as const).map(([label, rows]) => rows?.length ? (
              <section key={label} aria-label={label}>
                <h3 className="px-3 py-1 text-xs font-medium text-muted-foreground">{label}</h3>
                <ul>
                  {rows.map((booking) => (
                    <li key={booking._id}>
                      <Link
                        href={bookingPath(booking._id)}
                        preload={false}
                        className="grid w-full gap-0.5 rounded-md px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                        onClick={opensInPlace(() => {
                          goTo(new Date(`${booking.checkIn}T12:00:00`));
                          onPick(booking);
                          setText("");
                          setSearchOpen(false);
                        })}
                      >
                        <span className="flex items-center justify-between gap-2 font-medium">
                          <span className="min-w-0 truncate">{booking.guestName}</span>
                          <StatusBadge {...hotelStatus(statusKey(booking))} />
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {villaName(booking.propertyId)} · {displayDate(booking.checkIn)} → {displayDate(booking.checkOut)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {[booking.confirmationCode, booking.guestPhone].filter(Boolean).join(" · ")}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null)
          )}
          {results?.more ? <p role="status" className="px-3 py-2 text-sm text-muted-foreground">Showing the first {results.stays.length}. Type more to narrow it.</p> : null}
          {results?.older && results.stays.length < 3 ? <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{OLDER_STAYS}</p> : null}
        </div>
      ) : null}
    </AdminCalendarSearch>
  );
}
