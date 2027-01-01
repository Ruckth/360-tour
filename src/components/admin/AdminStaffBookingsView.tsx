import { useForReach } from "@/components/admin/customers/use-for-today";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { STAFF_VIEWS, staffDays, staffListDays, staffView, staffWeekStartsOn } from "./calendar-days";
import { StaffCalendarFilter } from "./StaffCalendarFilter";
import { useConvex, useMutation, useQuery } from "convex/react";
import { useAddress, useRecordInAddress } from "@/platform/address-state";
import { useSearchParams } from "@/platform/navigation";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { AllDatesResults, NextAppointmentJump, type SearchResult } from "./StaffCalendarLookup";
import { AskedHeart, hasAskedFor } from "@/components/admin/AskedFor";
import { FreedTime, useWhoFits, type Fit, type Freed } from "@/components/admin/waiting/freed";
import { useWaitingList, waitingWords } from "@/components/admin/waiting/use-waiting-list";
import { appointmentRevision, canEditTurnaround, canCorrectAppointmentTime, turnaroundMinutes, wasUndone } from "convex/shared/appointmentWindow";
import { format, isSameDay, isSameMonth, isSameYear, subMilliseconds } from "date-fns";
import { Ban, BedDouble, CalendarDays, Check, CircleDollarSign, Clock, Coffee, Filter, Play, PlusIcon, Timer, UserCheck, UserX, Users } from "lucide-react";
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FocusEvent } from "react";
import { EventCalendar } from "@/components/reui/event-calendar/event-calendar";
import { EventCalendarContent } from "@/components/reui/event-calendar/event-calendar-content";
import { minuteBlockStyle } from "@/components/reui/event-calendar/event-calendar-time-grid";
import { AdminCalendarHeader, AdminCalendarSearch, CalendarViewSelect, CalendarViewSwitch } from "@/components/admin/AdminCalendarHeader";
import { HourWithBeds } from "./HourWithBeds";
import type {
  CalendarEvent,
  CalendarView,
  EventCalendarProposedUpdate,
  EventCalendarResource,
} from "@/components/reui/event-calendar/event-calendar-types";
import { AdminStaffServicesManager, TimeOffDialog } from "@/components/admin/AdminStaffServicesManager";
import { BulkTimeOffDialog } from "@/components/admin/AdminStaffTimeOff";
import { coverWords, useNeedsCover } from "@/components/admin/cover/use-needs-cover";
import { TherapistMenu } from "@/components/admin/cover/TherapistMenu";
import type { CoverScope } from "@/components/admin/cover/CoverList";
import type { OffSaved } from "@/components/admin/in-hand/TherapistLines";
import { MoreMenu } from "@/components/ui/more-menu";
import { HowTo } from "@/components/admin/how-to/HowTo";
import { AppointmentSheet } from "@/components/admin/AppointmentSheet";
import { ServiceAddOnsLoading } from "@/components/admin/ServiceAddOnsNotes";
import { ServiceStripeCaptureReviews } from "@/components/admin/ServiceStripeCaptureReviews";
import { BreakEditDialog } from "@/components/admin/BreakEditDialog";
import { adminStaffTabPath, type AdminStaffTab } from "@/components/admin/admin-routes";
import { DisabledReason } from "@/components/admin/DisabledReason";
import type { AppointmentDraft } from "@/components/admin/NewAppointmentDialog";
import { lazySheet } from "@/components/admin/lazy-sheet";
import { PartyCount, PartyList, PartySpine } from "@/components/admin/PartyList";
import { cameTogether, partiesOf, type Party, type PartyEntry } from "@/lib/admin/parties";
import { usePhoneRules } from "./use-phone-rules";
import { useMayBook } from "./may-book";
import { useStaffAccess } from "./staff-access";
import { useShownDate } from "./use-shown-date";
import { keep, readKept } from "@/lib/react/kept-for-tab";
import { firstQuestion } from "./in-hand/first";
import { wantHand, WhenHeld, WithHand } from "./in-hand/load";
import { createHandScene, intoSight, placeUnder, type HandStart } from "./in-hand/scene";
import { canMove, firstName, guestName } from "@/lib/admin/in-hand/calendar";
import type { HandSnapshot } from "@/lib/admin/in-hand/hold";
import type { TimeWish } from "@/lib/admin/in-hand/places";
import { fiveOf, pageOf, SIDE_BY_SIDE, weekDays, weekFrom } from "@/lib/admin/in-hand/week";
import { Toast, useToast } from "@/components/ui/toast";
import { visitCost } from "convex/shared/serviceAddOns";
import { addDaysIso } from "convex/shared/dates";
import { formatMoney } from "@/shared/format";
import { CALENDAR_KEYS, useCalendarKeys } from "@/components/admin/calendar-keys";
import { useOpenNewFromLink } from "@/components/admin/use-open-from-link";
import { RescheduleDialog } from "@/components/admin/RescheduleDialog";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { OffscreenAppointmentCue } from "@/components/admin/OffscreenAppointmentCue";
import { StaffRosterView } from "@/components/admin/StaffRosterView";
import { StaffWeek, type WeekItem } from "@/components/admin/StaffWeek";
import { StaffPayGate } from "@/components/admin/staff-pay/StaffPayGate";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { TurnaroundDialog } from "@/components/admin/TurnaroundDialog";
import { CALENDAR_TONE_COLORS, TONES } from "@/components/admin/status-tones";
import { useIsMobile } from "@/hooks/use-mobile";
import { Card } from "@/components/ui/card";
import { Button, ButtonLink } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  breakFromDrag,
  moveProposal,
  turnaroundFromTail,
  type BreakBlock,
  type Ghost,
  type ScheduleData,
} from "@/lib/schedule-changes";
import {
  appointmentGuestLabel,
  APPOINTMENT_STATUSES,
  appointmentStatus,
  appointmentStatusColor,
  displayStatus,
  isOpenAppointmentOn,
  useNow,
  type AppointmentStatus,
} from "@/lib/staff-bookings";
import { localDateTimeUtc } from "convex/shared/schedule";
import { DAY_MS, RESORT_TIME_ZONE, resortTodayIso, resortMidnight } from "convex/shared/time";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { errorText } from "@/shared/format/errors";
import { STAFF_CALENDAR_FORMATS, staffDate, staffTime } from "@/shared/format/dates";
import { appointmentServiceLabel } from "@/lib/service-options";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { useStoredState } from "@/lib/use-stored-state";
import { cn } from "@/lib/utils";
import { parseStaffCalendarLink, staffRosterHref } from "@/lib/staff-links";
import { arrangeColumns, colorMap, eventColor, mergeColumnOrder } from "@/lib/admin/calendar-colors";
import { DENSITY_CLASS, useCalendarPreferences } from "@/lib/admin/use-calendar-preferences";
import { CalendarCustomize, CalendarLegend } from "@/components/admin/CalendarCustomize";
import { useTranslations } from "use-intl";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Appointment = Doc<"appointments">;
type EventData =
  | { kind: "appointment"; appointment: Appointment }
  /** The appointment's turnaround; it moves with the appointment and only its end resizes. */
  | { kind: "turnaround"; appointment: Appointment }
  | { kind: "block"; block: ScheduleData["blocks"][number] }
  | { kind: "off"; staffId: Id<"staff">; start: number; end: number };
/** The one change waiting for confirmation; `ghostId` is the calendar event drawn at the proposed place. */
type Proposal = { ghostId: string; ghost?: Ghost } & (
  | { kind: "reschedule"; appointment: Appointment; start: number; staffId: Id<"staff"> }
  | { kind: "turnaround"; appointment: Appointment; turnaroundMin?: number }
  | { kind: "break"; block: BreakBlock; times?: { start: string; end: string } }
);

// Cancelled appointments have their own toggle.
const STATUS_FILTERS: AppointmentStatus[] = ["booked", "arrived", "in_service", "completed", "no_show"];
const STATUS_ICONS = { booked: Clock, arrived: UserCheck, in_service: Play, completed: Check, unpaid: CircleDollarSign, no_show: UserX, cancelled: Ban };
const BLOCK_COLOR = CALENDAR_TONE_COLORS.muted;
/** listSchedule's limit. */
const MAX_SCHEDULE_DAYS = 14;
// Stable reference: the calendar rebuilds its settings when this object changes.
const CALENDAR_I18N = {
  viewNames: { resource: "Day", agenda: "List" }, formats: STAFF_CALENDAR_FORMATS,
  functions: { formatTitle: (view: CalendarView, { date, activeRange: { start, end } }: { date: Date; activeRange: { start: Date; end: Date } }) => {
    const last = subMilliseconds(end, 1), day = "d MMMM yyyy";
    return view === "resource" || isSameDay(start, last) ? format(date, STAFF_CALENDAR_FORMATS.dayTitle) : `${format(start, isSameMonth(start, last) ? "d" : isSameYear(start, last) ? "d MMMM" : day)}–${format(last, day)}`;
  } },
};


/** A set of ids remembered on this device (JSON in localStorage). */
function useStoredSet(key: string): [Set<string>, (next: Set<string>) => void] {
  const [stored, setStored] = useStoredState(key, "[]");
  const value = useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(stored);
      return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
    } catch {
      return new Set<string>();
    }
  }, [stored]);
  const update = useCallback((next: Set<string>) => setStored(JSON.stringify([...next])), [setStored]);
  return [value, update];
}

/** The staff filter trigger, e.g. "4 of 5 staff · 3 hidden appts": hiding people never hides their bookings silently. */
export function staffFilterLabel(visible: number, total: number, hiddenAppointments: number) {
  return `${visible} of ${total} staff${hiddenAppointments ? ` · ${hiddenAppointments} hidden ${hiddenAppointments === 1 ? "appt" : "appts"}` : ""}`;
}

// The form with every field: work already done, or a start the bar doesn't offer.
const NewAppointmentDialog = lazySheet(() => import("@/components/admin/NewAppointmentDialog"), "NewAppointmentDialog", { title: "New appointment", className: "lg:max-w-4xl" });
/** What the bar on the calendar's bottom edge is for. `id` starts it anew. */
type Bar = { id: number } & (
  /** A new booking in the hand. `then`: it was opened from the waiting list. */
  | { kind: "new"; start: HandStart; then?: WaitingBar }
  /** A booking that was tapped. `also`: cancelled together with it. `cancel`: opens at why it is cancelled. `waits`: for the waiting list, and this time of day. */
  | { kind: "open"; appointmentId: Id<"appointments">; also: readonly Id<"appointments">[]; cancel?: true; waits?: TimeWish; then?: CoverBar }
  /** One that moves, with whoever came along; `only`: without them. `then`: it needed cover, and the list of the others comes back after it. */
  | { kind: "move"; people: readonly Appointment[]; only: boolean; then?: CoverBar }
  | CoverBar
  | WaitingBar
  /** A break for a therapist, starting where the booking was that it takes the place of. */
  | { kind: "break"; at?: { start: number; staffId?: Id<"staff"> } }
);
/** Who needs somebody else while their therapist is away. `off`: the time off that was just saved, to take back. `next`: the one that goes first, once its day is here. */
type CoverBar = { kind: "cover"; scope: CoverScope; off?: { key: string; message: string }; next?: Id<"appointments"> };
/** Who waits for a place. `fits`: those who fit in time that just came free. `next`: the one that goes first. */
type WaitingBar = { kind: "waiting"; fits?: readonly Fit[]; next?: Id<"spaWaiting"> };
/** One list goes a month ahead. */
const coverFrom = (day: string): CoverScope => ({ from: day, to: addDaysIso(day, 30) });
/** A second tap right after saving would land on whatever is under the button. */
const AFTER_SAVE_MS = 320;

// Add-ons is its own chunk: the other Staff tabs never load its editor.
const AdminServiceAddOnsView = lazy(() =>
  import("@/components/admin/AdminServiceAddOnsView").then((module) => ({ default: module.AdminServiceAddOnsView })));

// Packages & vouchers is its own chunk.
const AdminVouchersView = lazy(() =>
  import("@/components/admin/AdminVouchersView").then((module) => ({ default: module.AdminVouchersView })));

// Pay is its own chunk too, and opens only for the owner while staff pay is switched on.
const PayScreen = lazy(() =>
  import("@/components/admin/staff-pay/PayScreen").then((module) => ({ default: module.PayScreen })));

/** One Staff bookings tab's content; the page for each [tab] route. */
export function AdminStaffBookingsView({ tab }: { tab: AdminStaffTab }) {
  if (tab === "pay") {
    return (
      <StaffPayGate>
        <Suspense fallback={<Spinner label="Loading pay" />}>
          <PayScreen />
        </Suspense>
      </StaffPayGate>
    );
  }
  if (tab === "addons") {
    return (
      <Suspense fallback={<ServiceAddOnsLoading />}>
        <AdminServiceAddOnsView />
      </Suspense>
    );
  }
  if (tab === "calendar") return <StaffCalendar />;
  if (tab === "packages") {
    return (
      <Suspense fallback={<Spinner label="Loading vouchers" />}>
        <AdminVouchersView />
      </Suspense>
    );
  }
  return (
    <>
      <div className="flex justify-end empty:hidden"><HowTo page={adminStaffTabPath(tab)} /></div>
      {tab === "roster" ? <StaffRosterView /> : <AdminStaffServicesManager section={tab} />}
    </>
  );
}

function StaffCalendar() {
  const branchId = useAdminBranch().current?.id, access = useStaffAccess();
  // A deep link (?date=&staff=&appointment=) opens that day, shows that person and the appointment once on arrival.
  // The open appointment and the shown day stay in the address.
  const record = useRecordInAddress("appointment");
  const shown = useShownDate("spa");
  const owner = access.email ?? "";
  const searchParams = useSearchParams();
  const link = parseStaffCalendarLink(searchParams);
  const [dismissedScope, setDismissedScope] = useState<string>();
  const scopedDay = link.openOnly && link.date !== dismissedScope ? link.date : undefined;
  const openDayStart = scopedDay ? resortMidnight(scopedDay) : undefined;
  // A guest's name may be typed here: kept for this tab and this day only, never in the address.
  const [search, setTyped] = useState(() => readKept("search:spa", owner, resortTodayIso()) ?? "");
  const setSearch = (next: string) => { setTyped(next); keep("search:spa", owner, next, resortTodayIso()); };
  // The view, colours, zoom and staff columns follow the signed-in person (useCalendarPreferences).
  const layout = useCalendarPreferences("staff");
  const prefs = layout.preferences;
  const setView = (next: CalendarView) => layout.update({ view: next });
  const t = useTranslations("Commerce.calendar");
  const phone = useIsMobile(640);
  const [bar, setBar] = useState<Bar | null>(null);
  // Something in the hand: a new booking, or one that moves.
  const holding = bar?.kind === "new" || bar?.kind === "move" || bar?.kind === "break";
  const openedId = bar?.kind === "open" ? bar.appointmentId : undefined;
  const view: CalendarView = scopedDay ? "agenda" : staffView(prefs.view, phone);
  const [range, setRange] = useState(() => link.date ? { from: resortMidnight(link.date), to: resortMidnight(link.date) + DAY_MS } : staffDays(staffView(prefs.view, phone), phone, shown.day));
  const date = useMemo(() => new Date(resortMidnight(shown.day)), [shown.day]);
  const { show: showDay } = shown;
  const setDate = useCallback((next: Date) => showDay(resortTodayIso(next.getTime())), [showDay]);
  const savedHiddenStaff = useMemo(() => new Set(prefs.hiddenColumns), [prefs.hiddenColumns]);
  const setHiddenStaff = (next: Set<string>) => layout.update({ hiddenColumns: [...next] });
  const [hiddenServices, setHiddenServices] = useStoredSet(branchId ? `admin.staff.hiddenServices:${branchId}` : "admin.staff.hiddenServices");
  const [hiddenStatuses, setHiddenStatuses] = useStoredSet("admin.staff.hiddenStatuses");
  // Cancelled appointments are kept but stay out of the working grid unless asked for.
  const [storedCancelled, setStoredCancelled] = useStoredState("admin.staff.showCancelled", "no");
  const showCancelled = storedCancelled === "yes";
  const setShowCancelled = (next: boolean) => setStoredCancelled(next ? "yes" : "no");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [selectedId, setSelectedId] = useState<Id<"appointments"> | null>(null);
  // D14: an appointment opened from "Search all dates" stays visible through the current filters and search until its sheet closes.
  const [revealed, setRevealed] = useState<SearchResult | null>(null);
  const [allDatesQuery, setAllDatesQuery] = useState<string | null>(null);
  const [offShift, setOffShift] = useState<{ staffId: Id<"staff">; start: number; end: number } | null>(null);
  const [draft, setDraft] = useState<AppointmentDraft | null>(null);
  const [editingTimeOff, setEditingTimeOff] = useState<Doc<"staffTimeOff"> | null>(null);
  /** Time off for more days, hours or people: who is ticked when it opens. */
  const [addingOff, setAddingOff] = useState<Id<"staff">[] | null>(null);
  const [scene] = useState(createHandScene), mayBook = useMayBook(), convex = useConvex();
  const [editsFirst, setEditsFirst] = useState(false);
  const [justSaved, setJustSaved] = useState(false), toast = useToast();
  // The list is asked for once the menu is opened, not with the calendar.
  const [asksWaiting, setAsksWaiting] = useState(false), waiting = useWaitingList(asksWaiting);
  const undoSave = useMutation(api.services.commands.undoTogether.undoTogether);
  const undoRoster = useMutation(api.services.roster.undo);
  const [error, setError] = useState("");
  const now = useNow();

  // Only an appointment the address brought: its day and person are read, and it opens as its full page.
  const linkedId = record.byLink ? record.id : null;
  const linked = useQuery(api.services.admin.resolveCalendarAppointment, linkedId ? { appointmentId: linkedId } : "skip");
  const linkedStaffId = linked?.staffId ?? link.staffId;
  const hiddenStaff = useMemo(() => {
    const visible = new Set(savedHiddenStaff);
    // Hiding somebody only changes the view: while a booking is in the hand everybody is shown.
    if (scopedDay || holding) visible.clear();
    if (linkedStaffId) visible.delete(linkedStaffId);
    if (revealed) visible.delete(revealed.staffId);
    return visible;
  }, [savedHiddenStaff, linkedStaffId, revealed, scopedDay, holding]);
  // A link followed on this page (another person, or Open only) starts afresh; the calendar's own day does not.
  const linkKey = `${link.staffId ?? ""}:${link.openOnly ? link.date : ""}`;
  const lastLink = useRef(linkKey);
  useEffect(() => {
    if (lastLink.current === linkKey) return;
    lastLink.current = linkKey;
    setDismissedScope(undefined);
    setEditingTimeOff(null);
    setSelectedId(null);
  }, [linkKey]);
  // The calendar asks for a new day as it shows it.
  const targetDay = linked ? resortTodayIso(linked.start) : link.date;
  const appliedDay = useRef(link.date);
  useEffect(() => {
    if (!targetDay || appliedDay.current === targetDay) return;
    appliedDay.current = targetDay;
    showDay(targetDay);
  }, [targetDay, showDay]);

  const reads = openDayStart === undefined ? range : { from: openDayStart, to: openDayStart + DAY_MS };
  const days = useKeptQuery(api.services.admin.listSchedule, useForReach({ ...reads, lists: false }));
  // Asked on their own: a booking changes the days, hardly ever these.
  const team = useKeptQuery(api.services.admin.listStaff, {});
  const services = useKeptQuery(api.services.admin.listServices, { includeArchived: true });
  // Archived people come with the days they still have appointments on.
  const archived = days?.staff;
  const staff = useMemo(() => team && archived ? [...team, ...archived] : undefined, [team, archived]);
  const { from: dataFrom, to: dataTo } = reads;
  const data = useMemo(() => days && staff && services ? { ...days, staff, services, from: dataFrom, to: dataTo } : undefined, [days, staff, services, dataFrom, dataTo]);

  const beds = days?.beds;
  // Asked once the days are here, so nothing waits for it.
  const cover = useNeedsCover(data !== undefined), needing = useMemo(() => new Set<string>(cover.rows.map((row) => row.appointmentId)), [cover.rows]);

  const staffById = useMemo(() => new Map((data?.staff ?? []).map((s) => [s._id as string, s])), [data?.staff]);
  const serviceById = useMemo(() => new Map((data?.services ?? []).map((s) => [s._id as string, s])), [data?.services]);
  const activeServices = useMemo(() => (data?.services ?? []).filter((s) => s.status === "active"), [data?.services]);

  // Staff in this person's column order; colours come from each profile, else an automatic preset.
  const orderedStaff = useMemo(
    () => arrangeColumns((data?.staff ?? []).map((s) => ({ ...s, id: s._id as string })), prefs.columnOrder),
    [data?.staff, prefs.columnOrder],
  );
  const visibleStaff = useMemo(() => orderedStaff.filter((s) => !hiddenStaff.has(s._id)), [orderedStaff, hiddenStaff]);
  const staffColors = useMemo(() => colorMap((data?.staff ?? []).map((s) => ({ id: s._id, color: s.color }))), [data?.staff]);
  const serviceColors = useMemo(() => colorMap((data?.services ?? []).map((s) => ({ id: s._id }))), [data?.services]);

  function closeAppointment() {
    setSelectedId(null);
    setEditsFirst(false);
    setRevealed(null);
    // The sheet asked before closing (or had nothing to lose). A link's person goes with it.
    record.close({ staff: null });
  }

  const moving = useMemo(() => bar?.kind === "move" ? (bar.only ? bar.people.slice(0, 1) : bar.people).map((a) => a._id) : [], [bar]);
  const appointments = useMemo(
    () =>
      (data?.appointments ?? []).filter(
        (a) => {
          if (openDayStart !== undefined) return isOpenAppointmentOn(a, openDayStart, openDayStart + DAY_MS, now);
          if (a._id === revealed?._id) return true;
          // What moves is in the hand, not in its old place.
          if (holding) return a.status !== "cancelled" && a.status !== "no_show" && !moving.includes(a._id);
          if (a._id === openedId) return true;
          return !hiddenStaff.has(a.staffId) &&
            (!search.trim() || `${appointmentGuestLabel(a)} ${serviceById.get(a.serviceId)?.name ?? ""} ${staffById.get(a.staffId)?.name ?? ""}`.toLowerCase().includes(search.trim().toLowerCase())) &&
            !hiddenServices.has(a.serviceId) &&
            !hiddenStatuses.has(a.status) &&
            (a.status !== "cancelled" || showCancelled && !wasUndone(a));
        },
      ),
    [data?.appointments, openDayStart, now, revealed, holding, moving, openedId, hiddenStaff, hiddenServices, hiddenStatuses, showCancelled, search, serviceById, staffById],
  );

  // Massages under one phone number on the same day, or booked together: one party, whatever the filters show.
  const phoneRules = usePhoneRules(data?.appointments);
  const entries = useMemo(() => (data?.appointments ?? []).filter((a) => a.status !== "cancelled" && a.status !== "no_show").map((a): PartyEntry => ({
    id: a._id, phone: a.contactHidden ? "" : a.guestPhone, from: resortTodayIso(a.start), to: addDaysIso(resortTodayIso(a.start), 1), order: a.start, mark: a.togetherId,
  })), [data?.appointments]);
  const parties = useMemo(() => partiesOf(entries, phoneRules), [entries, phoneRules]);
  const appointmentsInRange = appointments.filter(a => a.start < range.to && a.end > range.from);
  const noSearchMatches = !scopedDay && data !== undefined && search.trim() !== "" && appointmentsInRange.length === 0;
  const visibleStarts = appointmentsInRange.filter(a => a.status !== "cancelled").map(a => Number(staffTime(a.start).split(":")[0]));
  const firstAppointmentHour = visibleStarts.length ? Math.min(...visibleStarts) : 8;
  // Scroll to the earliest appointment once per range, when data first arrives — never again while staff
  // search, filter or another device books an earlier slot.
  const scrollKey = `${range.from}:${range.to}`;
  const [initialScroll, setInitialScroll] = useState<{ key: string; hour: number } | null>(null);
  if (data && initialScroll?.key !== scrollKey) setInitialScroll({ key: scrollKey, hour: firstAppointmentHour });
  const scrollToHour = initialScroll?.key === scrollKey ? initialScroll.hour : firstAppointmentHour;
  const bookedCount = appointmentsInRange.filter((a) => a.status !== "cancelled" && a.status !== "no_show").length;
  const countByStaff = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of appointments) {
      if (a.status !== "cancelled" && a.status !== "no_show") counts.set(a.staffId, (counts.get(a.staffId) ?? 0) + 1);
    }
    return counts;
  }, [appointments]);
  // Appointment coverage per person in the loaded range, independent of the staff filter, so hiding someone never hides their bookings silently.
  const allCountByStaff = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of data?.appointments ?? []) {
      if (a.status !== "cancelled" && a.status !== "no_show" && a.start < range.to && a.end > range.from) counts.set(a.staffId, (counts.get(a.staffId) ?? 0) + 1);
    }
    return counts;
  }, [data?.appointments, range]);
  const hiddenAppointmentCount = [...hiddenStaff].reduce((sum, id) => sum + (allCountByStaff.get(id) ?? 0), 0);

  // More therapists than a phone has room for: five at a time while something is held, starting with whoever has it.
  const heldBy = useSyncExternalStore(scene.subscribe, () => scene.get()?.held.map((piece) => `${piece.staffId} ${piece.start}`).join() ?? "", () => "");
  const shortest = useSyncExternalStore(scene.subscribe, () => scene.get()?.shortest ?? 60, () => 60);
  const paged = holding && phone && view === "resource" && visibleStaff.length > SIDE_BY_SIDE;
  const [turn, setTurn] = useState({ heldBy: "", page: 0, kept: [] as string[] });
  const five = paged ? fiveOf(visibleStaff.map((s) => s._id), turn.page, turn.kept) : [];
  if (paged && heldBy && heldBy !== turn.heldBy) {
    // A place that was pressed is in sight already: no column moves under the finger.
    const held = heldBy.split(",").map((one) => one.split(" ")[0]), seen = held.every((id) => five.includes(id as Id<"staff">));
    setTurn(seen ? { ...turn, heldBy } : { heldBy, page: pageOf(visibleStaff.map((s) => s._id), held[0]), kept: held });
  }
  const columns = five.join();
  const resources = useMemo<EventCalendarResource[]>(
    () => visibleStaff.filter((s) => !columns || columns.includes(s._id)).map((s) => ({ id: s._id, title: s.name, color: staffColors.get(s._id) })),
    [visibleStaff, staffColors, columns],
  );

  // The one booking that makes room is drawn where it goes.
  const roomTo = useSyncExternalStore(scene.subscribe, () => { const room = scene.get()?.room; return room ? `${room.appointmentId} ${room.staffId}` : ""; }, () => "");
  const events = useMemo<CalendarEvent<EventData>[]>(() => {
    const [makesRoom, goesTo] = roomTo.split(" ");
    const ghostFor = (id: string) => proposal?.ghostId === id ? proposal.ghost : undefined;
    if (!data) return [];
    const appointmentEvents = appointments.map((booked): CalendarEvent<EventData> => {
      const appointment = booked._id === makesRoom ? { ...booked, staffId: goesTo as Id<"staff"> } : booked;
      const ghost = ghostFor(appointment._id);
      const service = serviceById.get(appointment.serviceId);
      const staff = staffById.get(ghost?.staffId ?? appointment.staffId);
      return {
        id: appointment._id,
        title: `${appointmentGuestLabel(appointment)} · ${appointmentServiceLabel(service, appointment)}${staff ? ` · ${staff.name}` : ""}${partyWords(parties.get(appointment._id))}${staff && asked(appointment) ? ` · asked for ${staff.name}` : ""}${needing.has(appointment._id) ? " · needs cover" : ""}`,
        start: new Date(ghost?.start ?? appointment.start),
        end: new Date(ghost?.end ?? appointment.end),
        resourceId: ghost?.staffId ?? appointment.staffId,
        color: eventColor(prefs.colorBy, {
          status: appointment.status === "booked" ? "var(--color-slate-700)" : appointmentStatusColor(displayStatus(appointment)),
          serviceId: appointment.serviceId,
          resourceId: ghost?.staffId ?? appointment.staffId,
          services: serviceColors,
          resources: staffColors,
        }),
        readOnly: !canCorrectAppointmentTime(appointment, now),
        // The booked length is kept; a different length is a different service.
        resizable: false,
        priority: 1,
        data: { kind: "appointment", appointment },
      };
    });
    if (scopedDay) return appointmentEvents;
    // Every staff member's daily breaks side by side are noise in the week view.
    const blockEvents = data.blocks
      .filter((block) => !hiddenStaff.has(block.staffId) && (view === "resource" || block.kind === "time_off"))
      .map((block): CalendarEvent<EventData> => {
        const id = `block-${block.staffId}-${block.start}`;
        const ghost = ghostFor(id);
        const editable = block.kind === "break" && staffById.get(block.staffId)?.status === "active";
        return {
          id,
          title: `${block.label} · ${staffById.get(block.staffId)?.name ?? "Staff"}`,
          start: new Date(ghost?.start ?? block.start),
          end: new Date(ghost?.end ?? block.end),
          resourceId: block.staffId,
          color: BLOCK_COLOR,
          readOnly: !editable,
          // Bookings that were there before the time off keep the width of the column.
          behind: block.kind === "time_off",
          data: { kind: "block", block },
        };
      });
    // Shade time outside each person's rostered shifts.
    const offEvents = view === "resource"
      ? visibleStaff.flatMap((person) => {
          const gaps: Array<{ start: number; end: number }> = [];
          let cursor = range.from;
          for (const shift of data.shifts.filter((s) => s.staffId === person._id).sort((a, b) => a.start - b.start)) {
            if (shift.start > cursor) gaps.push({ start: cursor, end: shift.start });
            cursor = Math.max(cursor, shift.end);
          }
          if (cursor < range.to) gaps.push({ start: cursor, end: range.to });
          return gaps.map((gap): CalendarEvent<EventData> => ({
            id: `off-${person._id}-${gap.start}`,
            title: `Not working · ${person.name}`,
            start: new Date(gap.start),
            end: new Date(gap.end),
            resourceId: person._id,
            color: BLOCK_COLOR,
            readOnly: true,
            data: { kind: "off", staffId: person._id, start: gap.start, end: gap.end },
          }));
        })
      : [];
    // Cleanup/travel after a service blocks the staff member too. It follows its appointment
    // and only its end can be resized.
    const turnaroundEvents = view === "resource"
      ? appointments
          .filter((a) => a.blockedUntil > a.end && a.status !== "cancelled" && a.status !== "no_show")
          .map((appointment): CalendarEvent<EventData> => {
            const id = `turnaround-${appointment._id}`;
            const moved = ghostFor(appointment._id);
            const resized = ghostFor(id);
            const start = moved?.end ?? appointment.end;
            return {
              id,
              title: "Turnaround",
              start: new Date(start),
              end: new Date(resized?.end ?? start + appointment.blockedUntil - appointment.end),
              resourceId: moved?.staffId ?? (appointment._id === makesRoom ? goesTo : appointment.staffId),
              color: BLOCK_COLOR,
              readOnly: !canEditTurnaround(appointment),
              draggable: false,
              snapDuration: 5,
              minDuration: 0,
              data: { kind: "turnaround", appointment },
            };
          })
      : [];
    return [...offEvents, ...blockEvents, ...turnaroundEvents, ...appointmentEvents];
  }, [data, appointments, proposal, serviceById, staffById, hiddenStaff, now, view, visibleStaff, range, scopedDay, prefs.colorBy, serviceColors, staffColors, parties, roomTo, needing]);

  const today = resortTodayIso(now), week = weekDays(weekFrom(resortTodayIso(date.getTime()), today));
  const weekItems = useMemo((): WeekItem[] => view !== "week" || !data ? [] : [
    ...events.flatMap((event): WeekItem[] => {
      const start = event.start.getTime(), end = event.end.getTime(), staffId = event.resourceId ?? "", color = event.color ?? BLOCK_COLOR;
      if (event.data?.kind === "appointment") {
        const { appointment } = event.data, status = displayStatus(appointment);
        return [{
          id: appointment._id, staffId, start, end, until: end + appointment.blockedUntil - appointment.end, kind: "booking", color, time: staffTime(start),
          name: appointment.guestName || "Unnamed guest", what: appointmentServiceLabel(serviceById.get(appointment.serviceId), appointment), says: `${staffTime(start)} ${event.title}, ${appointmentStatus(status).label}`,
          quiet: ["completed", "no_show", "cancelled"].includes(appointment.status), struck: appointment.status === "cancelled", moves: !event.readOnly && !holding, asked: asked(appointment),
        }];
      }
      const block = event.data?.kind === "block" ? event.data.block : null;
      return block?.kind === "time_off" ? [{ id: block.timeOff._id, staffId, start, end, until: end, kind: "away", color, time: end - start < DAY_MS ? staffTime(start) : "", name: block.label, what: "", says: `${event.title}, from ${staffDate(block.timeOff.start, { weekday: true })}, ${staffTime(block.timeOff.start)}` }] : [];
    }),
    ...(phone || holding ? data.blocks.flatMap((block): WeekItem[] => block.kind === "break" ? [{ id: `break-${block.staffId}-${block.start}`, staffId: block.staffId, start: block.start, end: block.end, until: block.end, kind: "break", color: BLOCK_COLOR, time: staffTime(block.start), name: block.label, what: "", says: block.label }] : []) : []),
  ].sort((a, b) => a.start - b.start), [view, data, events, serviceById, holding, phone]);

  const renderEvent = useCallback(
    ({ occurrence, view: currentView }: { occurrence: { event: CalendarEvent<EventData> }; view: CalendarView }) => {
      const eventData = occurrence.event.data;
      if (!eventData) return null;
      if (eventData.kind === "off") {
        return <span data-calendar-off className="absolute inset-0 flex items-center justify-center rounded-[inherit] bg-muted bg-[repeating-linear-gradient(135deg,transparent_0_7px,color-mix(in_oklab,var(--color-foreground)_9%,transparent)_7px_8px)] text-xs text-muted-foreground">Not working</span>;
      }
      if (eventData.kind !== "appointment") {
        if (currentView === "agenda") return <span className="text-sm">{occurrence.event.title}</span>;
        return (
          <span className={cn("absolute inset-0 flex items-center justify-center gap-1.5 rounded-[inherit] text-xs font-medium text-muted-foreground", eventData.kind === "turnaround" ? "border border-dashed border-border bg-muted/60" : "bg-[repeating-linear-gradient(135deg,transparent_0_7px,color-mix(in_oklab,var(--color-foreground)_9%,transparent)_7px_8px)]")}>
            {eventData.kind === "turnaround" ? <Timer aria-hidden className="size-3.5 shrink-0" /> : <Coffee aria-hidden className="size-3.5 shrink-0" />}
            <span className={cn("truncate", holding && "hidden @[7rem]:inline")}>{eventData.kind === "turnaround" ? "Turnaround" : eventData.block.label}</span>
          </span>
        );
      }
      const { appointment } = eventData;
      const service = serviceById.get(appointment.serviceId);
      const staffName = currentView === "resource" ? null : staffById.get(occurrence.event.resourceId ?? appointment.staffId)?.name;
      const status = displayStatus(appointment);
      const StatusIcon = STATUS_ICONS[status];
      const party = parties.get(appointment._id);
      // While a booking is in the hand this only says who has the time: a phone's narrow columns show the first name.
      if (holding && currentView !== "agenda") return (
        <span data-appointment-chip className="block h-full w-full min-w-0 overflow-hidden text-start leading-tight whitespace-normal">
          <span className="block text-sm font-semibold break-words"><span className="@[8rem]:hidden">{firstName(appointment.guestName) || "No name"}</span><span className="hidden @[8rem]:inline">{appointment.guestName || "Unnamed guest"}</span></span>
          <span className="block text-xs text-foreground/80">{staffTime(occurrence.event.start.getTime())}<span className="hidden @[8rem]:inline"> · {appointmentServiceLabel(service, appointment)}</span></span>
        </span>
      );
      // Short timed chips only have room for one row. Keep their identity visible.
      if (!appointment.guestName && currentView !== "agenda" && occurrence.event.end.getTime() - occurrence.event.start.getTime() < 45 * 60_000) {
        return (
          <span data-appointment-chip data-appointment={appointment._id} data-opened={appointment._id === openedId || undefined} className="flex min-w-0 flex-1 items-center gap-1 text-xs leading-4 text-muted-foreground">
            <StatusIcon aria-label={appointmentStatus(status).label} className="size-3 shrink-0" />
            <span className="truncate">Unnamed</span>
            <span className="shrink-0 font-mono text-xs" title={appointment.confirmationCode}>
              {appointment.confirmationCode.slice(-6)}
            </span>
          </span>
        );
      }
      if (currentView === "agenda") return (
        <span data-appointment={appointment._id} data-opened={appointment._id === openedId || undefined} className={cn("flex w-full min-w-0 items-center justify-between gap-3", party && "ps-1.5")}>
          {party ? <PartySpine party={party} /> : null}
          <span className="grid min-w-0 gap-1 text-left">
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5"><span className={cn("text-[15px] font-medium", appointment.status === "cancelled" && "line-through")}>{appointment.guestName || "Unnamed guest"}</span>{asked(appointment) ? <AskedHeart /> : null}{party ? <PartyCount party={party} /> : null}</span>
            {!appointment.guestName ? <span className="font-mono text-xs text-muted-foreground">Ref {appointment.confirmationCode.slice(-6)}</span> : null}
            <span className="text-xs text-muted-foreground">{staffTime(occurrence.event.start.getTime())}–{staffTime(occurrence.event.end.getTime())} · {appointmentServiceLabel(service, appointment)}{staffName ? ` · ${staffName}` : ""}</span>
            {needing.has(appointment._id) ? <span className={cn("text-xs font-medium", TONES.warning.text)}>Needs cover</span> : null}
          </span>
          <StatusBadge {...appointmentStatus(status)} />
        </span>
      );
      // w-full: tall chips stack items-start, so without it the chip takes its text's width and runs
      // under the inline action instead of truncating inside the space the chip keeps for it.
      return (
        <span data-appointment-chip data-appointment={appointment._id} data-opened={appointment._id === openedId || undefined} className={cn("flex h-full w-full min-w-0 flex-1 flex-col gap-0.5", party && "ps-1")}>
          {party ? <PartySpine party={party} /> : null}
          <span className="flex min-w-0 items-center gap-1.5">
            <StatusIcon aria-label={appointmentStatus(status).label} className="size-3 shrink-0 @[12rem]:hidden" />
            <span className={cn("truncate text-sm font-semibold", !appointment.guestName && "text-muted-foreground", appointment.status === "cancelled" && "line-through")}>
              {appointment.guestName || "Unnamed guest"}
            </span>
            {asked(appointment) ? <AskedHeart /> : null}
            {party ? <PartyCount party={party} /> : null}
            <StatusBadge {...appointmentStatus(status)} className={cn("hidden @[12rem]:inline-flex", appointment.status === "cancelled" && "border border-current bg-transparent")} />
          </span>
          {!appointment.guestName ? <span className="font-mono text-xs text-muted-foreground" title={appointment.confirmationCode}>Ref {appointment.confirmationCode.slice(-6)}</span> : null}
          <span className="truncate text-xs text-muted-foreground">
            {staffTime(occurrence.event.start.getTime())} · {appointmentServiceLabel(service, appointment)}
            {staffName ? ` · ${staffName}` : ""}
          </span>
          {needing.has(appointment._id) ? <span className={cn("truncate text-xs font-medium", TONES.warning.text)}>Needs cover</span> : null}
        </span>
      );
    },
    [serviceById, staffById, parties, holding, openedId, needing],
  );

  const renderEventAction = useCallback(
    ({ occurrence: { event }, view: currentView }: { occurrence: { event: CalendarEvent<EventData> }; view: CalendarView }) => {
      if (holding || event.data?.kind !== "appointment" || !inlineNextStatus(event.data.appointment)) return null;
      if (currentView !== "agenda" && event.end.getTime() - event.start.getTime() < 60 * 60_000) return null;
      return <InlineNextStatus appointment={event.data.appointment} compact={currentView !== "agenda"} />;
    }, [holding],
  );

  // What the head of a column does, as of the newest render, so the columns are not drawn again for it.
  const headRun = useRef<{ onBreak: (staffId: Id<"staff">) => void; onSaved: (staffId: Id<"staff">, day: string, saved: OffSaved) => void }>({ onBreak: () => {}, onSaved: () => {} });
  const renderResourceHeader = useCallback(
    ({ resource }: { resource: EventCalendarResource }) => {
      const person = staffById.get(resource.id);
      if (!person) return resource.title;
      const count = countByStaff.get(resource.id) ?? 0;
      if (holding) return (
        <span className="@container block text-start">
          <span className="flex min-h-11 min-w-0 items-center gap-1.5 py-1 @min-[9rem]:gap-2.5">
            <StaffAvatar staff={person} className="hidden size-7 text-xs @min-[5.5rem]:flex @min-[9rem]:size-9" />
            <span className="min-w-0">
              <span className="block text-sm leading-tight font-semibold break-words whitespace-normal text-foreground">{person.name}</span>
              <span className="block text-xs font-normal text-muted-foreground">{count} booked</span>
            </span>
          </span>
        </span>
      );
      const shown = resortTodayIso(date.getTime()), from = resortMidnight(shown), to = from + DAY_MS;
      const off = (data?.blocks ?? []).flatMap((block) => block.kind === "time_off" && block.staffId === person._id && block.start < to && block.end > from ? [block.timeOff] : []);
      const away = off.some((one) => one.start <= from && one.end >= to);
      const who = <>
        <StaffAvatar staff={person} className="size-9" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-foreground">{person.name}</span>
          <span className="block truncate text-xs font-normal text-muted-foreground">
            {person.status === "archived" ? "Archived · " : away ? "Off · " : ""}
            {count === 1 ? "1 appointment" : `${count} appointments`}
          </span>
        </span>
      </>;
      return (
        <span className="relative flex min-h-11 w-full min-w-0 items-center gap-2.5 py-1 pr-28 text-start">
          {person.status === "archived" ? who : (
            <TherapistMenu
              person={person} day={shown} today={resortTodayIso(now)} off={off}
              onBreak={() => headRun.current.onBreak(person._id)} onOther={() => setAddingOff([person._id])} onEdit={setEditingTimeOff} onSaved={(saved) => headRun.current.onSaved(person._id, shown, saved)}
            >{who}</TherapistMenu>
          )}
          <OffscreenAppointmentCue resourceId={resource.id} appointments={appointments.filter(a => a.staffId === resource.id && a.status !== "cancelled")} />
        </span>
      );
    },
    [staffById, countByStaff, appointments, holding, data?.blocks, date, now],
  );

  const renderColumnOverlay = useMemo(() => holding
    ? ({ resource, day, boundsStartMin }: { resource: EventCalendarResource; day: Date; boundsStartMin: number }) => (
      <WhenHeld store={scene}>
        {({ HandColumn }) => <HandColumn store={scene} staffId={resource.id as Id<"staff">} name={resource.title} date={resortTodayIso(day.getTime())} from={boundsStartMin} block={minuteBlockStyle} />}
      </WhenHeld>
    ) : undefined, [holding, scene]);

  /** Drops the calendar can't turn into a proposal are refused before they land. */
  const canDropEvent = useCallback(
    (update: EventCalendarProposedUpdate<EventData>) => {
      const eventData = update.event.data;
      if (!eventData) return false;
      if (eventData.kind === "appointment") {
        const staffId = update.resourceId ?? eventData.appointment.staffId;
        return serviceById.get(eventData.appointment.serviceId)?.staffIds.includes(staffId as Id<"staff">) ?? false;
      }
      if (eventData.kind === "turnaround") {
        return update.source === "resize-end" && (update.resourceId ?? eventData.appointment.staffId) === eventData.appointment.staffId;
      }
      // A break stays in its own staff column and on its own date.
      if (eventData.kind === "block" && eventData.block.kind === "break") {
        const { block } = eventData;
        return (update.resourceId ?? block.staffId) === block.staffId && breakFromDrag(block, update.start.getTime(), update.end.getTime()) !== null;
      }
      return false;
    },
    [serviceById],
  );

  function propose(next: Proposal, ghostId: string, ghost: Ghost) {
    setProposal({ ...next, ghostId, ghost });
    setError("");
  }

  function dismissProposal() {
    setProposal(null);
  }

  const statusSwatch = (key: (typeof APPOINTMENT_STATUSES)[number]) => (key === "booked" ? "var(--color-slate-700)" : appointmentStatusColor(key));
  const legend = prefs.colorBy === "service"
    // Active services, plus archived ones that still have an appointment on screen.
    ? (data?.services ?? []).filter((s) => s.status === "active" || appointmentsInRange.some((a) => a.serviceId === s._id))
        .map((s) => ({ id: s._id, label: s.name, color: serviceColors.get(s._id)! }))
    : prefs.colorBy === "resource"
      ? visibleStaff.map((s) => ({ id: s._id, label: s.name, color: staffColors.get(s._id)! }))
      : APPOINTMENT_STATUSES.map((key) => ({ id: key, label: appointmentStatus(key).label, color: statusSwatch(key) }));
  const customize = (
    <CalendarCustomize
      colorBy={prefs.colorBy}
      colorByOptions={[{ value: "status", label: t("status") }, { value: "service", label: t("service") }, { value: "resource", label: t("staff") }]}
      onColorBy={(colorBy) => layout.update({ colorBy })}
      density={prefs.density}
      onDensity={(density) => layout.update({ density })}
      legend={legend}
      columns={orderedStaff.map((s) => ({ id: s._id, label: s.name, color: staffColors.get(s._id)! }))}
      columnsTitle={t("staffColumns")}
      hidden={savedHiddenStaff}
      onColumns={(next) => layout.update(next.columnOrder ? { columnOrder: mergeColumnOrder(prefs.columnOrder, next.columnOrder) } : next)}
      disabled={!layout.ready}
      onReset={layout.reset}
      customised={layout.customised}
      error={layout.error}
    />
  );

  const sheetId = linkedId ?? selectedId;
  const selected = data?.appointments.find((a) => a._id === sheetId) ?? null;
  const familyOf = (id: string) => {
    const party = parties.get(id);
    if (!party) return null;
    const members = party.ids.flatMap((memberId) => {
      const member = data?.appointments.find((a) => a._id === memberId);
      return member ? [{ id: memberId, name: member.guestName || "Unnamed guest", owes: owesWords(member),
        detail: [appointmentServiceLabel(serviceById.get(member.serviceId), member), staffTime(member.start), staffById.get(member.staffId)?.name].filter(Boolean).join(" · ") }] : [];
    });
    return <PartyList party={party} members={members} current={id} onOpen={(memberId) => openPage(memberId as Id<"appointments">)} />;
  };
  const filterCount = hiddenServices.size + hiddenStatuses.size;
  const proposedAppointment = proposal && proposal.kind !== "break"
    ? proposal.appointment
    : undefined;
  const show = (next: DistributiveOmit<Bar, "id"> | null) => {
    setRevealed(null);
    // Where it fits is shown on the whole calendar.
    if (next && next.kind !== "open") setDismissedScope(scopedDay);
    setBar((before) => next && { ...next, id: (before?.id ?? 0) + 1 });
  };
  const goToDay = showDay;
  /** The empty places are asked for together with the bar's code, not after it. */
  const askAhead = (start: HandStart) => {
    wantHand();
    if (!start.booking && !start.back && !start.asked && !start.customer) convex.prewarmQuery({ query: api.services.places.openPlaces, args: firstQuestion(activeServices, start) });
  };
  const take = (start: HandStart, then?: WaitingBar) => {
    toast.dismiss();
    askAhead(start);
    show({ kind: "new", start, then });
    goToDay(start.date);
  };
  /** What was in the hand and isn't booked can be had back. */
  const tellLeft = (left: HandSnapshot | null, then?: WaitingBar) => {
    if (left) toast.show(`${guestName(left.booking.guest) || "The booking"} isn’t booked${left.booking.waitingId ? ", and stays on the waiting list" : ""}.`, { label: "Undo", run: () => take({ date: left.date, back: left }, then) });
  };
  const opened = openedId && data ? data.appointments.find((a) => a._id === openedId) ?? null : null;
  const mates = useMemo(() => {
    if (!openedId) return [];
    const ids = [...cameTogether(openedId, entries, parties), ...(bar?.kind === "open" ? bar.also : [])];
    return (data?.appointments ?? []).filter((a) => a._id !== openedId && ids.includes(a._id));
  }, [openedId, entries, parties, bar, data?.appointments]);
  // While another day or view is read there is no `data`; the bar goes on with what it had (`WithHand`).
  const inBar = data && { schedule: data, opened, mates };
  const openPage = (appointmentId: Id<"appointments">) => {
    setSelectedId(appointmentId);
    record.open(appointmentId);
  };
  const openBooking = (appointmentId: Id<"appointments">, also: readonly Id<"appointments">[] = []) => {
    toast.dismiss();
    setSelectedId(null);
    record.open(appointmentId);
    show({ kind: "open", appointmentId, also });
  };
  /** From the move bar: its card, at why it is cancelled. The calendar may show another day by then. `waits`: they go on the waiting list for this time of day. */
  const cancelInstead = (one: Appointment, then?: CoverBar, waits?: TimeWish) => {
    openBooking(one._id);
    setBar((before) => before?.kind === "open" ? { ...before, cancel: true, then, waits } : before);
    goToDay(resortTodayIso(one.start));
  };
  // Back took the appointment out of the address: its card and page go with it.
  const [recorded, setRecorded] = useState(record.id);
  if (recorded !== record.id) {
    setRecorded(record.id);
    if (!record.id) {
      setSelectedId(null);
      setEditsFirst(false);
      if (bar?.kind === "open") setBar(null);
    }
  }
  // The address says what is on show. A card that goes on to another appointment (the one still to be refunded)
  // takes the address with it; one that made way for a move, a new booking or nothing takes it out.
  const onShow = selectedId ?? openedId;
  const followCard = useEffectEvent(() => {
    if (!record.id || record.byLink || record.id === onShow) return;
    if (onShow) record.open(onShow);
    else record.close();
  });
  useEffect(() => followCard(), [record.id, record.byLink, onShow]);
  /** The booking on the calendar gets the focus back, when the bar had it. */
  const closeOpened = () => {
    const chip = document.activeElement?.closest("[data-in-hand]") ? openedChip() : null;
    show(null);
    chip?.focus({ preventScroll: true });
  };
  const said = (message: string, undo?: () => Promise<unknown>) => {
    setJustSaved(true);
    toast.show(message, undo && { label: "Undo", run: undo });
  };
  const whoFits = useWhoFits(toast, today, (fits) => show({ kind: "waiting", fits, ...(fits.length === 1 ? { next: fits[0].waitingId } : {}) }));
  /** The same when time came free with it: who waits for a place is said there too, once that is known. */
  const saidFreed = (message: string, undo: () => Promise<unknown>, freed: readonly Freed[]) => {
    said(message, undo);
    void whoFits(freed, { message, undo: { label: "Undo", run: undo } });
  };
  /** Who needs cover from this day on. What was just saved of their time off can be taken back from here. */
  const openCover = (next: Omit<CoverBar, "kind">) => {
    setSelectedId(null);
    if (record.id) record.close();
    show({ kind: "cover", ...next });
    if (next.off) sayOff(next.off);
  };
  const sayOff = ({ key, message }: NonNullable<CoverBar["off"]>, freed: readonly Freed[] = []) => saidFreed(message, async () => {
    await undoSave({ key });
    setBar((before) => before?.kind === "cover" ? null : before);
  }, freed);
  useEffect(() => {
    headRun.current = {
      onBreak: (staffId) => show({ kind: "break", at: { start: Math.max(now, resortMidnight(resortTodayIso(date.getTime())) + DAY_MS / 2), staffId } }),
      onSaved: (staffId, day, { key, message, needCover, freed }) => {
        if (needCover) openCover({ scope: { from: day, to: day, staffIds: [staffId] }, off: { key, message } });
        else sayOff({ key, message }, freed);
      },
    };
  });
  // A link from Today, the roster or the time-off window: its list, or that one booking, once the calendar is here.
  const coverLink = link.cover && `${link.date}:${link.cover}`, [followed, setFollowed] = useState<string>();
  if (coverLink && data && followed !== coverLink) {
    setFollowed(coverLink);
    setBar((before) => ({ id: (before?.id ?? 0) + 1, kind: "cover", scope: coverFrom(link.date!), ...(link.cover === "all" ? {} : { next: link.cover as Id<"appointments"> }) }));
  } else if (!coverLink && followed) setFollowed(undefined);
  const { write: writeAddress } = useAddress();
  useEffect(() => { if (followed) writeAddress({ cover: null }); }, [followed, writeAddress]);
  // The one that goes next, once its day is read. Whoever came along stays, unless somebody says otherwise.
  const goesNext = bar?.kind === "cover" && bar.next ? data?.appointments.find((a) => a._id === bar.next) : undefined;
  if (goesNext && bar?.kind === "cover") {
    const { id, scope, off } = bar, list: CoverBar = { kind: "cover", scope, off };
    const others = cameTogether(goesNext._id, entries, parties).flatMap((one) => data?.appointments.find((a) => a._id === one && a.start === goesNext.start && canMove(a, now)) ?? []);
    setBar(canMove(goesNext, now) ? { id: id + 1, kind: "move", people: [goesNext, ...others], only: others.length > 0, then: list } : { id: id + 1, ...list });
  }
  /** It goes back on its unpaid bill too; where it couldn't, somebody has to know, or it is never paid. */
  const undoCancel = async (key: string) => {
    const off = (await undoSave({ key })).filter((one) => one.offBill).map((one) => data?.appointments.find((a) => a._id === one.appointmentId)?.guestName.trim() || "Walk-in");
    if (off.length) toast.show(`${off.join(" and ")} ${off.length > 1 ? "are" : "is"} booked again, but not on the bill any more. Add the massage again in Checkout.`, undefined, "stays");
  };
  const newStart = (): HandStart => ({ date: resortTodayIso(Math.max(range.from, Date.now())) });
  const startNew = () => {
    if (!holding) take(newStart());
  };
  useCalendarKeys(data && activeServices.length > 0 && mayBook ? startNew : undefined, toast);
  // Who a chat is with, or whose page this was pressed on, is asked for before the bar opens, so it opens with them in it.
  const chatGuest = useQueryStatus(api.services.chatTimes.guest, mayBook && link.asked ? { sessionId: link.asked.chat as Id<"conversations"> } : "skip");
  const saved = useQueryStatus(api.services.guests.savedGuest, mayBook && link.customerId ? { customerId: link.customerId as Id<"customers"> } : "skip");
  useOpenNewFromLink(Boolean(data) && activeServices.length > 0 && mayBook && (!link.asked || !chatGuest.isPending) && (!link.customerId || !saved.isPending), () => {
    // A free time pressed on the roster: that therapist, from then.
    if (!holding && link.date && link.bookAt) take({ date: link.date, wanted: { start: localDateTimeUtc(link.date, link.bookAt), staffId: link.staffId as Id<"staff"> | undefined }, ...(link.asked ? { asked: { serviceId: link.asked.serviceId as Id<"services">, durationMin: link.asked.minutes, people: link.asked.people, ...(chatGuest.data ? { chat: link.asked.chat as Id<"conversations"> } : {}), guest: chatGuest.data ?? null } } : {}) });
    else if (!holding && saved.data) take({ ...newStart(), customer: saved.data });
    else startNew();
  });
  // Saved: a second tap in the same moment does nothing.
  useEffect(() => {
    if (!justSaved) return;
    const timer = setTimeout(() => setJustSaved(false), AFTER_SAVE_MS);
    return () => clearTimeout(timer);
  }, [justSaved]);
  // On a phone the bar covers part of the page, so the calendar takes the screen above it and goes back after.
  // The list is as long as the page and only gets room below it.
  const pageList = view === "agenda" && phone && !holding;
  const card = useRef<HTMLDivElement>(null), fills = bar !== null && !pageList;
  useEffect(() => {
    if (!fills || !window.matchMedia("(width < 48rem)").matches) return;
    const before = window.scrollY;
    // At once: a page that still glides moves what the next tap is meant for.
    card.current?.scrollIntoView({ block: "start", behavior: "instant" });
    return () => window.scrollTo({ top: before, behavior: "instant" });
  }, [fills]);

  // What was just saved, or the therapist whose day was opened from the week, is brought into sight once it is there.
  const landing = useRef<string | null>(null);
  useEffect(() => {
    if (!landing.current || bar) return;
    const there = document.querySelector<HTMLElement>(landing.current);
    if (!there) return;
    landing.current = null;
    intoSight(chipOf(there) ?? there);
  });
  const lands = (appointmentId: string) => { landing.current = `[data-appointment="${appointmentId}"]`; };
  const openDay = (day: string, staffId?: string) => {
    if (openedId && staffId) {
      show(null);
      return;
    }
    if (openedId) show(null);
    if (staffId) landing.current = `[data-slot=event-calendar-day-column][data-ec-resource="${staffId}"]`;
    setView("resource");
    goToDay(day);
    // That day is read at once, so `landing` doesn't come down on the calendar of the week just before it goes.
    setRange({ from: resortMidnight(day), to: resortMidnight(day) + DAY_MS });
  };
  const dropOn = (id: string, day: string, staffId: string) => {
    const appointment = data?.appointments.find((a) => a._id === id);
    if (!appointment || proposal || holding) return;
    const start = appointment.start + resortMidnight(day) - resortMidnight(resortTodayIso(appointment.start));
    const next = moveProposal(appointment, { start, staffId: staffId as Id<"staff"> });
    if (next) propose({ kind: "reschedule", appointment, ghostId: id, ...next }, id, { start, end: start + appointment.end - appointment.start, staffId: next.staffId });
  };

  const scheduleKey = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
      {prefs.colorBy === "status" ? APPOINTMENT_STATUSES.map((key) => {
        const StatusIcon = STATUS_ICONS[key];
        return <span key={key} className="flex items-center gap-1.5">
          <StatusIcon aria-hidden className="size-3" style={{ color: statusSwatch(key) }} />
          {appointmentStatus(key).label}
        </span>;
      }) : <CalendarLegend items={legend} className="contents" />}
      <span className="flex items-center gap-1.5">
        <Coffee aria-hidden className="size-3" />
        Break or time off
      </span>
      <span className="flex items-center gap-1.5"><Timer aria-hidden className="size-3 rounded-sm border border-dashed border-border bg-muted/60" />Turnaround</span>
      <span className="flex items-center gap-1.5"><span aria-hidden className="size-3 rounded-sm bg-muted bg-[repeating-linear-gradient(135deg,transparent_0_3px,color-mix(in_oklab,var(--color-foreground)_20%,transparent)_3px_4px)]" />Not working</span>
      {beds && view === "resource" ? <span className="flex items-center gap-1.5"><BedDouble aria-hidden className="size-3" />Beds in use</span> : null}
      <span className="ms-auto hidden sm:inline pointer-coarse:hidden">
        Drag a booking or break to propose a change · Bangkok time
      </span>
    </div>
  );

  const header = (
    <AdminCalendarHeader layoutLoading={!layout.ready} search={scopedDay ? undefined : <AdminCalendarSearch inline label="Search appointments" placeholder="Guest, service or staff" value={search} onChange={setSearch} />} primaryAction={mayBook ? <DisabledReason reason={data && activeServices.length === 0 && "Add a service first: appointments are for a service."}>
          <Button
            size="sm"
            // The bar has the one filled button while a booking is open.
            variant={bar ? "outline" : "default"}
            aria-label="New appointment"
            aria-keyshortcuts="N"
            title="New appointment · N"
            disabled={!data || activeServices.length === 0}
            onClick={startNew}
            onPointerEnter={wantHand}
            onPointerDown={() => { if (!holding) askAhead(newStart()); }}
            onFocus={wantHand}
          >
            <PlusIcon aria-hidden className="size-4" />
            {/* Short below lg, so the tablet toolbar keeps the view switch and this button on one row. */}
            <span className="lg:hidden">New</span><span className="hidden lg:inline">New appointment</span>
          </Button>
        </DisabledReason> : undefined}>
      <span className="hidden items-center gap-1.5 px-1 text-xs text-muted-foreground lg:flex">
        <CalendarDays aria-hidden className="size-3.5" />
        {bookedCount} {bookedCount === 1 ? "appointment" : "appointments"}
      </span>
      {cover.first && bar?.kind !== "cover" ? (
        <Button size="sm" variant="ghost" className={cn("h-9 px-2 font-semibold", TONES.warning.text)} onPointerEnter={wantHand} onClick={() => { toast.dismiss(); openCover({ scope: coverFrom(cover.first!) }); goToDay(cover.first!); }}>{coverWords(cover.count, cover.more)}</Button>
      ) : null}
      {!scopedDay && (
        <>
          <StaffCalendarFilter
            disabled={!layout.ready}
            icon={<Users aria-hidden className="size-4" />}
            label={staffFilterLabel(visibleStaff.length, data?.staff.length ?? 0, hiddenAppointmentCount)}
            groups={[
              {
                title: "Staff",
                items: orderedStaff.map((s) => ({ id: s._id, label: `${s.name} · ${allCountByStaff.get(s._id) ?? 0}`, detail: s.role })),
                hidden: savedHiddenStaff,
                onChange: setHiddenStaff,
              },
            ]}
          />
          <StaffCalendarFilter
            icon={<Filter aria-hidden className="size-4" />}
            label="Filters"
            count={filterCount}
            extra={<label className="flex min-h-11 items-center gap-2 border-t border-border px-4 text-sm"><input type="checkbox" checked={showCancelled} onChange={e => setShowCancelled(e.target.checked)} className="size-4 accent-foreground" />Show cancelled</label>}
            groups={[
              {
                title: "Services",
                items: (data?.services ?? []).map((s) => ({ id: s._id, label: s.name })),
                hidden: hiddenServices,
                onChange: setHiddenServices,
              },
              {
                title: "Status",
                items: STATUS_FILTERS.map((status) => ({ id: status, label: appointmentStatus(status).label })),
                hidden: hiddenStatuses,
                onChange: setHiddenStatuses,
              },
            ]}
          />
          {customize}
          <MoreMenu label="More for the calendar" note={CALENDAR_KEYS} className="size-9 pointer-coarse:size-11" onOpen={() => { if (mayBook) { wantHand(); setAsksWaiting(true); } }} items={[
            { label: "Waiting list", description: waiting && waitingWords(waiting.length), hidden: !mayBook, disabled: !data, onSelect: () => { toast.dismiss(); show({ kind: "waiting" }); } },
            { label: "Add time off…", disabled: !data, onSelect: () => setAddingOff([]) },
          ]} />
        </>
      )}
      {data === undefined ? <Spinner label="Loading appointments" /> : null}
    </AdminCalendarHeader>
  );

  return (
    <FreedTime.Provider value={(freed) => void whoFits(freed)}>
    <SteppedContext.Provider value={(message, undo) => toast.show(message, { label: "Undo", run: undo })}>
      <ServiceStripeCaptureReviews />
      {linkedId && linked === null && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
          <p role="status">This linked appointment is no longer available. You can continue in the calendar or return to Therapists.</p>
          <Button size="sm" variant="outline" onClick={closeAppointment}>Dismiss appointment link</Button>
        </div>
      )}
      {scopedDay && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
          <p role="status">Open appointments · {staffDate(resortMidnight(scopedDay))}{data ? ` · ${appointments.length}` : ""}</p>
          <Button size="sm" variant="outline" onClick={() => setDismissedScope(scopedDay)}>Show full calendar</Button>
        </div>
      )}
      <Card ref={card} data-bar={bar !== null || undefined} onFocus={bar ? seeFocused : undefined} style={{ "--in-hand-hour": `min(6rem, ${(2.75 * 60) / shortest}rem)` } as CSSProperties} className="max-md:data-bar:mb-(--in-hand-bar) scroll-mt-(--admin-top) max-sm:-mx-4 max-sm:-mb-4 max-sm:rounded-none max-sm:border-x-0 max-sm:shadow-none flex min-h-0 flex-1 flex-col gap-0 overflow-hidden md:overflow-clip py-0 [&_*]:border-border">
        <EventCalendar<EventData>
          events={events}
          view={view}
          onViewChange={(next) => { setDismissedScope(scopedDay); setView(next); }}
          date={date}
          onDateChange={(next) => { if (openedId) show(null); if (scopedDay && resortTodayIso(next.getTime()) !== scopedDay) setDismissedScope(scopedDay); setDate(next); }}
          views={[...STAFF_VIEWS]}
          // listSchedule serves at most 14 days; the list defaults to 30.
          agendaDayCount={scopedDay || holding ? 1 : staffListDays(phone)}
          weekStartsOn={staffWeekStartsOn(today)}
          resources={resources}
          timeZone={RESORT_TIME_ZONE}
          dayStartHour={6}
          dayEndHour={23}
          interval={60}
          snapDuration={15}
          scrollToHour={Math.max(6, Math.min(22, scrollToHour))}
          i18n={CALENDAR_I18N}
          interactions={{ drag: !holding, resize: !holding, selectSlot: false }}
          classNames={holding ? HOLDING_CLASSES : { noEvents: noSearchMatches ? "hidden" : undefined, event: "scroll-my-4 scroll-ms-(--ec-gutter-width,0px) max-md:scroll-mb-[calc(var(--in-hand-bar,0px)+var(--admin-tab-bar,0px)+1rem)] [&:has([data-opened])]:ring-2 [&:has([data-opened])]:ring-foreground [&:has([data-appointment-chip])]:border-l-[3px] [&:has([data-appointment-chip])]:border-l-(--ec-event-color) [&:has([data-appointment-chip])]:bg-card [&:has([data-appointment-chip])]:hover:bg-muted", dayColumn: "[&>div:has([data-calendar-off])]:w-full! [&>div:has([data-calendar-off])]:left-0!" }}
          renderEvent={renderEvent}
          renderEventAction={renderEventAction}
          renderAgendaEvent={renderEvent}
          renderResourceHeader={renderResourceHeader}
          renderColumnOverlay={renderColumnOverlay}
          renderTimeGutterSlot={beds && (({ time }) => <HourWithBeds hour={time.getTime()} beds={beds} />)}
          renderResourceCorner={!holding || !phone ? undefined : () => paged
            ? <WhenHeld store={scene}>{({ HandCorner }) => <HandCorner store={scene} shown={resources.map((one) => one.id)} others={visibleStaff.length - resources.length} onNext={() => setTurn({ ...turn, page: turn.page + 1, kept: [] })} />}</WhenHeld>
            : <CalendarViewSelect disabled={!layout.ready} icon={<CalendarDays aria-hidden className="size-4 shrink-0" />} className="h-full w-full justify-center rounded-none px-0" />}
          renderNoEvents={() => <div className="grid justify-items-center gap-3"><p className="text-sm text-muted-foreground">No appointments.</p>{data && layout.ready && !scopedDay && !search.trim() ? <NextAppointmentJump key={`${view}:${date.getTime()}`} from={range.to} filters={{ hiddenStaffIds: [...hiddenStaff] as Id<"staff">[], hiddenServiceIds: [...hiddenServices] as Id<"services">[], hiddenStatuses: [...hiddenStatuses], includeCancelled: showCancelled }} filtered={hiddenStaff.size + filterCount > 0} onOpen={(start) => setDate(new Date(start))} /> : null}{mayBook ? <Button disabled={!data || activeServices.length === 0} onClick={startNew}>New appointment</Button> : null}</div>}
          canDropEvent={canDropEvent}
          onEventClick={(occurrence, event) => {
            const eventData = occurrence.event.data;
            if (holding) {
              // Selecting it would move the calendar's focus.
              event.preventDefault();
              const pressed = placeUnder(event);
              const { resourceId, start } = occurrence.event;
              if (pressed || resourceId) scene.get()?.tap(pressed?.staffId ?? resourceId as Id<"staff">, pressed?.start ?? start.getTime());
              return;
            }
            if (eventData?.kind === "appointment") openBooking(eventData.appointment._id);
            if (eventData?.kind === "off") setOffShift({ staffId: eventData.staffId, start: eventData.start, end: eventData.end });
            if (eventData?.kind === "turnaround" && canEditTurnaround(eventData.appointment)) {
              setProposal({ kind: "turnaround", appointment: eventData.appointment, ghostId: occurrence.event.id });
            }
            if (eventData?.kind === "block" && eventData.block.kind === "time_off") setEditingTimeOff(eventData.block.timeOff);
            if (eventData?.kind === "block" && eventData.block.kind === "break" && !occurrence.event.readOnly) {
              setProposal({ kind: "break", block: eventData.block, ghostId: occurrence.event.id });
            }
          }}
          onSlotClick={(slot) => {
            // The first tap beside an open booking only closes it.
            if (openedId) {
              show(null);
              return;
            }
            if (slot.allDay || !data || activeServices.length === 0 || !mayBook) return;
            const start = slot.date.getTime();
            if (holding) {
              scene.get()?.tap(slot.resourceId as Id<"staff">, start);
              return;
            }
            // A time that is over is written down in the form, as work that was done.
            if (view === "resource" && start >= Date.now()) {
              take({ date: resortTodayIso(start), wanted: { start, staffId: slot.resourceId as Id<"staff"> | undefined } });
              return;
            }
            setDraft({
              // Preserve the selected historical slot for staff record entry.
              date: resortTodayIso(start),
              staffId: slot.resourceId as Id<"staff"> | undefined,
              start,
            });
          }}
          onEventUpdate={(update) => {
            const eventData = update.event.data;
            // One pending change at a time; nothing is saved until it's confirmed.
            if (update.source === "api" || !eventData || proposal || holding) return false;
            const start = update.start.getTime();
            const end = update.end.getTime();
            const id = update.event.id;
            if (eventData.kind === "appointment") {
              const { appointment } = eventData;
              const next = moveProposal(appointment, { start, staffId: update.resourceId as Id<"staff"> | undefined });
              if (!next) return false;
              propose({ kind: "reschedule", appointment, ghostId: id, ...next }, id, { start, end, staffId: next.staffId });
              return true;
            }
            if (eventData.kind === "turnaround" && update.source === "resize-end") {
              const { appointment } = eventData;
              const turnaroundMin = turnaroundFromTail(appointment, end);
              if (turnaroundMin === turnaroundMinutes(appointment)) return false;
              propose({ kind: "turnaround", appointment, ghostId: id, turnaroundMin }, id, { start: appointment.end, end, staffId: appointment.staffId });
              return true;
            }
            if (eventData.kind === "block" && eventData.block.kind === "break") {
              const { block } = eventData;
              const times = breakFromDrag(block, start, end);
              if (!times) return false;
              propose({ kind: "break", block, ghostId: id, times }, id, { start, end, staffId: block.staffId });
              return true;
            }
            return false;
          }}
          onRangeChange={({ range: visible }) => {
            const from = visible.start.getTime();
            // Never ask for more than listSchedule serves, whatever the view.
            const to = Math.min(visible.end.getTime(), from + MAX_SCHEDULE_DAYS * DAY_MS);
            setRange((current) => (current.from === from && current.to === to ? current : { from, to }));
          }}
          loading={data === undefined}
          // Only the phone list grows with the page; from tablet up the calendar fills a fixed-height card and scrolls inside it.
          scrollMode={pageList ? "page" : "contained"}
          className={cn(DENSITY_CLASS[prefs.density], pageList ? "w-full" : "h-[calc(100dvh-10rem)] min-h-[31rem] w-full md:h-auto md:min-h-0 md:flex-1",
            fills && "max-md:h-[calc(100dvh-var(--admin-tab-bar,0px)-var(--in-hand-bar,14rem)-var(--strip,0px))]",
            // On a small phone, or with large text, the page scrolls as well, so some hours stay above the bar.
            holding && "max-md:min-h-72")}
        >
          {!holding ? header : view === "week" ? <AdminCalendarHeader bare layoutLoading={!layout.ready} /> : (
            <WhenHeld store={scene} before={header}>
              {({ HandDays }) => (
                <HandDays store={scene} before={header}>
                  <div className="shrink-0 max-lg:hidden"><CalendarViewSwitch disabled={!layout.ready} /></div>
                  <div className="shrink-0 max-sm:hidden lg:hidden"><CalendarViewSelect disabled={!layout.ready} /></div>
                </HandDays>
              )}
            </WhenHeld>
          )}
          <p role="status" className="border-b border-border px-4 py-2 text-sm text-muted-foreground empty:sr-only">
            {!scopedDay && search.trim() ? (
              <>
                {noSearchMatches ? "No matching appointments" : "Searching"} in {scopeLabel(range)}.{" "}
                {search.trim().length >= 2 ? (
                  <Button type="button" variant="link" className="h-auto p-0 font-medium text-foreground underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => setAllDatesQuery(search.trim())}>
                    Search all dates
                  </Button>
                ) : null}
              </>
            ) : null}
          </p>
          {revealed && data && revealed.start < range.to && revealed.end > range.from ? (
            <p role="status" className="border-b border-border px-4 py-2 text-sm">
              {data.appointments.some((a) => a._id === revealed._id)
                ? "Showing this appointment even though your filters or search would hide it."
                : "That appointment is no longer on the calendar. It may have been moved or removed; search again."}
            </p>
          ) : null}
          {allDatesQuery ? (
            <AllDatesResults
              query={allDatesQuery}
              staffById={staffById}
              serviceById={serviceById}
              onOpen={(result) => {
                setAllDatesQuery(null);
                openBooking(result._id);
                setRevealed(result);
                setDate(new Date(result.start));
              }}
              onClose={() => setAllDatesQuery(null)}
            />
          ) : null}
          {data && (data.staff.length === 0 || activeServices.length === 0) ? (
            <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/40 px-4 py-3 text-sm">
              <p className="min-w-0 flex-1 text-muted-foreground">
                {data.staff.length === 0
                  ? "No staff yet. Add the people who perform services, then the services guests can book."
                  : "No services yet. Add what guests can book and who performs it."}
              </p>
              <ButtonLink href={adminStaffTabPath(data.staff.length === 0 ? "staff" : "services")} size="sm">
                {data.staff.length === 0 ? "Add staff" : "Add a service"}
              </ButtonLink>
            </div>
          ) : null}
          {error ? (
            <Alert variant="destructive" layout="strip">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {view === "week" ? (
            <StaffWeek
              dates={week} today={today} staff={visibleStaff} items={weekItems} shifts={data?.shifts ?? []} bars={phone || holding} compact={prefs.density === "compact"} holding={holding} openedId={openedId}
              onDay={openDay}
              onItem={(id) => {
                const block = data?.blocks.find((one) => one.kind === "time_off" && one.timeOff._id === id);
                if (block?.kind === "time_off") setEditingTimeOff(block.timeOff);
                else openBooking(id as Id<"appointments">);
              }}
              canDrop={(id, staffId) => serviceById.get(data?.appointments.find((a) => a._id === id)?.serviceId ?? "")?.staffIds.includes(staffId as Id<"staff">) ?? false}
              onDrop={dropOn}
              head={(day) => <WhenHeld store={scene}>{({ HandWeekHead }) => <HandWeekHead store={scene} date={day} />}</WhenHeld>}
              cell={(person, day, hours) => <WhenHeld store={scene}>{({ HandWeekCell }) => <HandWeekCell store={scene} person={person} date={day} hours={hours} />}</WhenHeld>}
            />
          ) : holding && view === "agenda" ? (
            <WhenHeld store={scene} before={<EventCalendarContent />}>{({ HandList }) => <HandList store={scene} staff={visibleStaff} today={today} views={<span className="-me-2 sm:hidden"><CalendarViewSelect disabled={!layout.ready} /></span>} />}</WhenHeld>
          ) : <EventCalendarContent />}
        </EventCalendar>
        {bar && (bar.kind !== "open" || opened || !data) ? (
          <WithHand given={inBar} onClose={() => show(null)}>
            {({ InHand, BreakHand, CoverHand, MoveHand, OpenBooking, WaitingHand }, { schedule, opened, mates }) => bar.kind === "waiting" ? (
              <WaitingHand
                key={bar.id} fits={bar.fits} next={bar.next} staff={staff ?? []} serviceById={serviceById} onClose={() => show(null)}
                onBook={(start) => take(start, { kind: "waiting" })} onAdd={() => take({ ...newStart(), lists: true }, { kind: "waiting" })}
                onSaid={({ key, message }) => said(message, () => undoSave({ key }))}
              />
            ) : bar.kind === "cover" ? (
              <CoverHand
                key={bar.id} scope={bar.scope} today={today} staff={team ?? []} onClose={() => show(null)}
                onRow={(row) => { toast.dismiss(); setBar({ ...bar, next: row.appointmentId }); goToDay(resortTodayIso(row.start)); }}
                onDone={() => show(null)}
                onGiven={({ key, count }) => {
                  const { scope, off } = bar;
                  said(`${count} ${count === 1 ? "booking is" : "bookings are"} with somebody else now, same time`, async () => {
                    await undoSave({ key });
                    openCover({ scope, off });
                  });
                }}
              />
            ) : bar.kind === "new" ? (
              <InHand
                key={bar.id} start={bar.start} store={scene} schedule={schedule} services={activeServices} staff={team ?? []} mayChangeBeds={access.capabilities.settings}
                date={resortTodayIso(date.getTime())} onDate={goToDay} onClose={(left) => { show(bar.then ?? null); tellLeft(left, bar.then); }}
                onForm={(held) => setDraft({ date: resortTodayIso(Math.max(range.from, Date.now())), staffId: held.massage.staffId, held })}
                onBreak={(left, at) => { show({ kind: "break", at }); tellLeft(left); }}
                onWaits={({ key, message, stays, back }) => {
                  show(bar.then ?? null);
                  setJustSaved(true);
                  toast.show(message, { label: "Undo", run: async () => {
                    await undoSave({ key });
                    take({ date: back.date, back, lists: bar.start.lists }, bar.then);
                  } }, stays ? "stays" : undefined);
                }}
                onSaved={({ key, start, appointmentId, message, stays, back }) => {
                  setBar(null);
                  lands(appointmentId);
                  setJustSaved(true);
                  goToDay(resortTodayIso(start));
                  toast.show(message, { label: "Undo", run: async () => {
                    await undoSave({ key });
                    take({ date: back.date, back }, bar.then);
                  } }, stays ? "stays" : undefined);
                }}
              />
            ) : bar.kind === "break" ? (
              <BreakHand
                key={bar.id} from={bar.at} store={scene} schedule={schedule} staff={team ?? []} date={resortTodayIso(date.getTime())} onDate={goToDay} onClose={() => show(null)}
                onSaved={({ batchId, message }) => {
                  show(null);
                  said(message, batchId ? () => undoRoster({ batchId }) : undefined);
                }}
              />
            ) : bar.kind === "move" ? (
              <MoveHand
                key={bar.id} people={bar.people} only={bar.only} away={needing.has(bar.people[0]._id)} onOnly={(only) => setBar({ ...bar, only })} onCancel={(one) => cancelInstead(one, bar.then)} onWait={mayBook ? (one, time) => cancelInstead(one, bar.then, time) : undefined} store={scene} schedule={schedule} serviceById={serviceById} staff={team ?? []} mayChangeBeds={access.capabilities.settings}
                date={resortTodayIso(date.getTime())} onDate={goToDay} onClose={() => show(bar.then ?? null)}
                onGone={(message) => { show(bar.then ?? null); toast.show(message, undefined, "stays"); }}
                onSaved={({ key, start, from, message, freed }) => {
                  show(bar.then ?? null);
                  lands(bar.people[0]._id);
                  goToDay(resortTodayIso(start));
                  saidFreed(message, async () => {
                    await undoSave({ key });
                    lands(bar.people[0]._id);
                    goToDay(resortTodayIso(from));
                    if (bar.then) show(bar.then);
                  }, freed);
                }}
              />
            ) : opened ? (
              <OpenBooking
                key={bar.kind === "open" && bar.cancel ? `${opened._id} cancel` : opened._id} cancelling={bar.kind === "open" && bar.cancel} waits={bar.kind === "open" ? bar.waits : undefined} appointment={opened} mates={mates} services={activeServices} serviceById={serviceById} staffById={staffById} mayBook={mayBook} onSize={seeOpened}
                onMove={() => {
                  toast.dismiss();
                  show({ kind: "move", people: [opened, ...mates.filter((mate) => mate.start === opened.start && canMove(mate, now))], only: false });
                  goToDay(resortTodayIso(Math.max(opened.start, resortMidnight(resortTodayIso(now)))));
                }}
                onStart={take} onOpen={(id) => openBooking(id)} onClose={closeOpened} onSaid={said}
                onPage={(editing = false) => {
                  setEditsFirst(editing);
                  setSelectedId(opened._id);
                  show(null);
                }}
                onCancelled={({ key, ids, owed, message, freed }) => {
                  // What was paid stays in sight until it is given back.
                  show(owed.length ? { kind: "open", appointmentId: owed[0], also: ids } : bar.kind === "open" && bar.then || null);
                  saidFreed(message, () => undoCancel(key), freed);
                }}
              />
            ) : null}
          </WithHand>
        ) : null}
        {view !== "agenda" && bar === null && (<>
          <details className="shrink-0 border-t border-border px-4 py-1 text-xs text-muted-foreground open:pb-3 sm:hidden">
            <summary className="min-h-9 cursor-pointer content-center rounded-sm focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11">Key</summary>
            {scheduleKey}
          </details>
        <div className="hidden shrink-0 border-t border-border px-4 py-3 sm:block">{scheduleKey}</div>
        </>)}
      </Card>

      {justSaved ? <div aria-hidden className="fixed inset-0 z-[70]" /> : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} style={{ bottom: "calc(var(--admin-tab-bar, 0px) + var(--in-hand-bar, 0px) + 1rem)" }} />
      <AppointmentSheet
        key={selected?._id ?? "closed"}
        editsFirst={editsFirst}
        party={selected ? familyOf(selected._id) : null}
        appointment={selected}
        appointments={data?.appointments}
        services={activeServices}
        staffById={staffById}
        serviceById={serviceById}
        onAddPerson={(next) => {
          closeAppointment();
          setDraft(next);
        }}
        onBookAgain={(appointment) => {
          if (activeServices.length === 0) return;
          closeAppointment();
          setDraft({ date: resortTodayIso(Math.max(appointment.start, Date.now())), staffId: appointment.staffId, rebook: appointment });
        }}
        onClose={closeAppointment}
      />
      {proposal?.kind === "reschedule" && proposedAppointment ? (
        <RescheduleDialog
          appointment={proposedAppointment}
          serviceName={serviceById.get(proposedAppointment.serviceId)?.name ?? "Service"}
          staffById={staffById}
          initial={{ start: proposal.start, staffId: proposal.staffId }}
          onClose={dismissProposal}
          onFailed={setError}
        />
      ) : null}
      {proposal?.kind === "turnaround" && proposedAppointment ? (
        <TurnaroundDialog
          appointment={proposedAppointment}
          serviceDefaultMin={serviceById.get(proposedAppointment.serviceId)?.bufferMin}
          initialMin={proposal.turnaroundMin}
          appointments={data?.appointments}
          onClose={dismissProposal}
        />
      ) : null}
      {proposal?.kind === "break" ? (
        <BreakEditDialog
          block={proposal.block}
          staffName={staffById.get(proposal.block.staffId)?.name ?? "Staff"}
          initial={proposal.times}
          onClose={dismissProposal}
        />
      ) : null}
      {offShift ? (
        <Dialog open onOpenChange={(open) => !open && setOffShift(null)}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>{staffById.get(offShift.staffId)?.name ?? "Staff"} is not working</DialogTitle>
              <DialogDescription>
                {staffDate(offShift.start, { weekday: true })} · {staffTime(offShift.start)}–{offShift.end - offShift.start >= DAY_MS ? "end of day" : staffTime(offShift.end)} is outside their rostered shift, so it can&apos;t be booked here.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setOffShift(null)}>Close</Button>
              <ButtonLink href={staffRosterHref({ date: resortTodayIso(offShift.start), staffId: offShift.staffId })}>Open roster week</ButtonLink>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {editingTimeOff ? (
        <TimeOffDialog
          key={editingTimeOff._id}
          timeOff={editingTimeOff}
          team={team ?? []}
          onDone={({ key, message, freed }) => saidFreed(message, () => undoSave({ key }), freed)}
          onClose={() => setEditingTimeOff(null)}
        />
      ) : null}
      {addingOff ? (
        <BulkTimeOffDialog staff={(team ?? []).filter((person) => person.status === "active")} initial={{ staffIds: addingOff, from: resortTodayIso(date.getTime()) }} onClose={() => setAddingOff(null)} />
      ) : null}
      {data && draft ? (
        <NewAppointmentDialog
          key={`${draft.date}-${draft.staffId ?? ""}-${draft.start ?? ""}-${draft.rebook?._id ?? ""}-${draft.another ? "another" : ""}`}
          draft={draft}
          services={activeServices}
          staff={data.staff}
          onClose={() => setDraft(null)}
          onCreated={(id, start, { said }) => {
            setDraft(null);
            setBar(null);
            setDate(new Date(start));
            // Over the opened appointment nobody would read it.
            if (said) toast.show(said, undefined, "stays");
            else openPage(id);
          }}
        />
      ) : null}
    </SteppedContext.Provider>
    </FreedTime.Provider>
  );
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** With the therapist they asked for, while it is on. */
const asked = (appointment: Appointment) => hasAskedFor(appointment) && appointment.status !== "cancelled" && appointment.status !== "no_show";

/** The button of a booking on the calendar. */
const chipOf = (part: Element | null) => part?.closest<HTMLElement>("[data-slot=event-calendar-event],[data-slot=week-booking]") ?? null;
const openedChip = () => chipOf(document.querySelector("[data-opened]"));
/** It stays in sight above the bar. The calendar gets its new height first. */
const seeOpened = () => { requestAnimationFrame(() => intoSight(openedChip())); };
/** With the keyboard nothing on the calendar gets the focus behind the bar. */
const seeFocused = ({ target }: FocusEvent<HTMLElement>) => { if (target.matches("[data-empty-place]:focus-visible, [data-slot=event-calendar-event]:focus-visible, [data-slot=week-booking]:focus-visible")) intoSight(target); };

/** While a booking is in the hand everything taken is flat grey, so what is empty stands out. */
const HOLDING_CLASSES = {
  event: "bg-[color-mix(in_oklab,var(--color-muted),var(--color-foreground)_9%)]! [&:has([data-appointment-chip])]:border-l-[3px] [&:has([data-appointment-chip])]:border-l-(--ec-event-color)",
  // A phone shares its width between the therapists, so everybody's empty places are in sight.
  // A short massage is drawn high enough for a finger, with no place over the next one.
  timeGrid: "pointer-coarse:[--ec-hour-height:max(var(--ec-hour-height-override),var(--in-hand-hour,0rem))]! max-md:min-w-0 max-md:[--ec-gutter-width:3rem] max-md:[--ec-resource-col-min:3.25rem]",
  allDaySection: "hidden",
  resourceHeader: "max-md:px-1.5",
  dayColumn: "bg-muted/70 max-md:[--ec-event-gutter:0.25rem] [&>div:has([data-calendar-off])]:w-full! [&>div:has([data-calendar-off])]:left-0!",
};

const partyWords = (party: Party | undefined) => (party ? ` · ${party.index} of ${party.size} ${party.samePhone ? "under this number" : "who came together"}` : "");

/** What one massage of a party still owes. An amount only where nothing else (a stay, a package, a deposit) changes it. */
function owesWords(a: Appointment) {
  if (a.paymentStatus !== "unpaid") return a.paymentStatus === "paid" ? "Paid" : "Refunded";
  if (a.coverage) return "Package";
  if (a.bookingId) return "On the stay bill";
  return a.rangeOffer || a.amountPaid > 0 ? "Unpaid" : `${formatMoney(visitCost(a), a.currency)} unpaid`;
}

function scopeLabel(range: { from: number; to: number }) {
  const last = range.to - 1;
  return resortTodayIso(range.from) === resortTodayIso(last)
    ? staffDate(range.from, { weekday: true })
    : `${staffDate(range.from, { weekday: true })} – ${staffDate(last, { weekday: true })}`;
}

/** The first forward step the details sheet would offer, when it is an operational one; completion stays in the sheet with its payment cues. */
export function inlineNextStatus(appointment: Pick<Appointment, "status">): "arrived" | "in_service" | null {
  return appointment.status === "booked" ? "arrived" : appointment.status === "arrived" ? "in_service" : null;
}
const INLINE_LABELS = { arrived: "Mark arrived", in_service: "Start service" } as const;

/** Where the chip's button says what it did: the chip changes under it, so the notice is the calendar's. */
const SteppedContext = createContext<(message: string, undo: () => Promise<unknown>) => void>(() => {});

/** D16: one genuine next-status action on the calendar chip, through the same mutation and revision check as the sheet. */
export function InlineNextStatus({ appointment, compact = false }: { appointment: Appointment; compact?: boolean }) {
  const updateStatus = useMutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus);
  const takeBack = useMutation(api.services.commands.undoAppointmentStep.undoAppointmentStep);
  const stepped = useContext(SteppedContext);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const next = inlineNextStatus(appointment);
  if (!next) return null;
  // Chips open the sheet on click and start drags on pointer down; this control does neither.
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1" onPointerDown={stop} onClick={stop} onKeyDown={stop}>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={cn("h-7 px-2 text-xs", compact && "max-w-28 px-1.5 @[16rem]:px-2")}
        title={INLINE_LABELS[next]}
        aria-disabled={pending}
        aria-label={`${INLINE_LABELS[next]}: ${appointmentGuestLabel(appointment)}`}
        onClick={async (event) => {
          if (pending) return;
          const button = event.currentTarget;
          // Starting service removes the shortcut. Keep keyboard focus on this appointment.
          const opener = next === "in_service" && document.activeElement === button
            ? button.closest('[data-slot="event-calendar-action"]')?.parentElement?.querySelector<HTMLElement>('[data-slot="event-calendar-event"]')
            : null;
          opener?.focus({ preventScroll: true });
          setPending(true);
          setError("");
          try {
            const { _id: appointmentId } = appointment, revision = appointmentRevision(appointment);
            const result = await updateStatus({ appointmentId, status: next, expectedRevision: revision });
            if (result?.undo) stepped(`${appointmentGuestLabel(appointment)}: ${next === "arrived" ? "marked arrived" : "service started"}.`, () => takeBack({ appointmentId, expectedRevision: revision + 1 }));
          } catch (err) {
            setError(errorText(err, "Could not update the appointment."));
            if (opener && document.activeElement === opener) button.focus({ preventScroll: true });
          } finally {
            setPending(false);
          }
        }}
      >
        {pending ? <Spinner className="text-current" /> : null}
        {compact && !pending && (next === "arrived" ? <UserCheck aria-hidden className="size-4 @[16rem]:hidden" /> : <Play aria-hidden className="size-4 @[16rem]:hidden" />)}
        <span className={compact ? "hidden @[16rem]:inline" : undefined}>{INLINE_LABELS[next]}</span>
      </Button>
      {error ? <span role="alert" className="max-w-full wrap-anywhere text-xs text-destructive">{error}</span> : null}
    </span>
  );
}
