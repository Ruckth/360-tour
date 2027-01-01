import { Alert, AlertDescription } from "@/components/ui/alert";
import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useRouter } from "@/platform/navigation";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { Archive, ArchiveRestore, CalendarOff, Check, Minus, Pencil, PlusIcon, Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { ServiceDialog } from "@/components/admin/ServiceDialog";
import { ServicePrices } from "@/components/admin/AdminServicePrices";
import { ServiceStaffMatrix } from "@/components/admin/AdminServiceStaffMatrix";
import { BulkTimeOffDialog, TimeOffFields, TimeOffSaved, readTimeOff, useChangeTimeOff, useSaveTimeOff, type Person, type SavedTimeOff } from "@/components/admin/AdminStaffTimeOff";
import { staffCalendarHref } from "@/lib/staff-links";
import type { Freed } from "@/components/admin/waiting/freed";
import { adminSettingsTabPath, adminStaffProfilePath } from "@/components/admin/admin-routes";
import { useStaffAccess } from "@/components/admin/staff-access";
import Link from "@/platform/link";
import type { Href } from "@/platform/href";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { DisabledReason } from "@/components/admin/DisabledReason";
import { ServiceThumbZoom } from "@/components/admin/ServicePhoto";
import { ArchiveAccess, linkedAccess, SignInPicker, StaffSignIn, type LinkedAccess } from "@/components/admin/StaffSignIn";
import { LineLinkPanel } from "@/components/admin/LineLinkPanel";
import { CalendarColorPicker } from "@/components/admin/CalendarColorPicker";
import { useTranslations } from "use-intl";
import { StaffAvatarPhotoButton, StaffListPhotoButton } from "@/components/admin/StaffAvatarPhoto";
import { HistoryDisclosure, RecordHistoryPanel } from "@/components/admin/RecordHistoryPanel";
import { usePhotoDraft } from "@/components/admin/usePhotoDraft";
import { useLiveDraft } from "@/components/admin/use-live-draft";
import { NEW_WEEK, dayOf, editWeek, openWeek, planWeek, sameWeek, settleWeek, shownWeek, toggleDay, type Break, type Shift, type Week, type WeekClash, type WeekDraft, type WeekEdit } from "@/components/admin/staff-week";
import { ConflictNotice, showClash } from "@/components/admin/ConflictNotice";
import { isCalendarColorKey } from "convex/shared/calendarColors";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { formatMoney } from "@/shared/format";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TimePicker } from "@/components/ui/time-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Toast, ToastLine, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { WEEKDAYS } from "@/lib/staff-bookings";
import { timeOffInput, timeOffRange, timeOffRangeProblem } from "convex/shared/timeOff";
import { resortTodayIso } from "convex/shared/time";
import { formatTimeOff } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { durationList, hasDurations, priceSpan, serviceOptions } from "@/lib/service-options";
import { cn } from "@/lib/utils";
import { useViewInAddress } from "@/platform/view-in-address";

type Staff = Doc<"staff">;
type Service = Doc<"services">;
type TimeOff = Doc<"staffTimeOff">;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Hours as one line, e.g. "Mon–Fri 09:00–18:00". Mixed schedules list each shift. */
function hoursSummary(staff: Staff) {
  if (!staff.workingHours.length) return "No working hours";
  const shifts = new Map<string, number[]>();
  for (const row of staff.workingHours) {
    const key = `${row.start}–${row.end}`;
    shifts.set(key, [...(shifts.get(key) ?? []), row.weekday]);
  }
  return [...shifts]
    .map(([time, days]) => (days.length === 7 ? `Daily ${time}` : `${days.sort().map((d) => WEEKDAYS[d]).join(", ")} ${time}`))
    .join(" · ");
}

export function AdminStaffServicesManager({ section }: { section: "staff" | "services" }) {
  const staff = useQuery(api.services.admin.listStaff, { includeArchived: true });
  const services = useQuery(api.services.admin.listServices, { includeArchived: true });
  const [editing, setEditing] = useState<{ kind: "staff"; staff?: Staff } | { kind: "service"; service?: Service } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState({ staff: "", services: "" });
  const [view, setView] = useViewInAddress<"list" | "matrix" | "prices">("view", "list", (value) => value === "matrix" || value === "prices");
  const [viewDirty, setViewDirty] = useState(false);
  const [bulkTimeOff, setBulkTimeOff] = useState(false);
  const archiveStaff = useMutation(api.services.commands.archiveStaff.archiveStaff);
  const setStaffGrant = useMutation(api.auth.staffAccess.setGrant);
  const setMarketingGrant = useMutation(api.marketing.access.setGrant);
  const archiveService = useMutation(api.services.commands.archiveService.archiveService);
  const updateStaff = useMutation(api.services.commands.updateStaff.updateStaff);
  const updateService = useMutation(api.services.commands.updateService.updateService);
  const convex = useConvex();
  const router = useRouter();
  const [error, setError] = useState("");
  const archiveNotice = useToast();
  const confirm = useConfirm();
  // Team is owner-only (isOwnerOnlySettingsTab); others see where it lives without a link they can't open.
  const caps = useStaffAccess().capabilities;
  const canManageTeam = caps.operations && caps.manageTeam;
  // Staff tabs ask via hasDirtyUnsavedGuard(); navigations and reloads are guarded here.
  const { confirmDiscard } = useUnsavedGuard(viewDirty && section === "services" && view !== "list");
  /** Who does what and Prices stand in place of the list, with their own Save and none of its tools. */
  const bulk = section === "services" && view !== "list";

  if (view === "list" && viewDirty) setViewDirty(false);

  async function switchView(next: "list" | "matrix" | "prices") {
    if (next === view) return;
    if (!(await confirmDiscard())) return;
    setViewDirty(false);
    setView(next);
  }

  if (!staff || !services) {
    return (
      <section role="status" aria-label={`Loading ${section}`} className="max-sm:-mx-4">
        <div className="flex items-center gap-2 border-b border-border px-4 pb-3">
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
        <ul className="divide-y divide-border">
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i} className="flex items-center gap-3 px-4 py-3">
              <Skeleton className="size-10 rounded-full" />
              <div className="grid flex-1 gap-1.5">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3 w-64 max-w-full" />
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const staffNames = new Map(staff.map((s) => [s._id as string, s.name]));
  const rows = section === "staff" ? staff : services;
  const archivedCount = rows.filter((row) => row.status === "archived").length;
  const needle = search[section].trim().toLowerCase();
  const matchingStaff = staff.filter((person) => (
    (showArchived || person.status === "active") && `${person.name} ${person.role}`.toLowerCase().includes(needle)
  ));
  const matchingServices = services.filter((service) => {
    if (!showArchived && service.status !== "active") return false;
    const assignees = service.staffIds.map((id) => staffNames.get(id) ?? "");
    return [service.name, service.category, ...assignees].join(" ").toLowerCase().includes(needle);
  });
  const visibleCount = section === "staff" ? matchingStaff.length : matchingServices.length;
  const hasActiveStaff = staff.some((s) => s.status === "active");

  async function run(action: () => Promise<unknown>, fallback: string) {
    setError("");
    try {
      await action();
    } catch (err) {
      setError(errorText(err, fallback));
    }
  }

  async function archivePerson(person: Staff) {
    const upcoming = await convex.query(api.services.admin.countUpcomingAppointments, { staffId: person._id });
    if (upcoming) {
      if (
        await confirm({
          title: `${person.name} has ${plural(upcoming, "upcoming appointment")}`,
          description: "Reassign or cancel them on the calendar before archiving.",
          confirmLabel: "Open calendar",
        })
      ) {
        // Land on the earliest blocking appointment's date with this person shown and that appointment open.
        const first = await convex.query(api.services.admin.firstUpcomingAppointment, { staffId: person._id });
        router.push(staffCalendarHref(first ? { date: resortTodayIso(first.start), staffId: person._id, appointmentId: first.appointmentId } : { staffId: person._id }));
      }
      return;
    }
    const theirServices = services!.filter((s) => s.status === "active" && s.staffIds.includes(person._id));
    const orphaned = theirServices.filter((s) => s.staffIds.length === 1);
    // Whoever manages the team also sees which sign-in they leave behind, and ends it here.
    const access: LinkedAccess | null = canManageTeam ? await linkedAccess(convex, person._id) : null;
    let endAccess = access?.removable ?? false;
    const confirmed = await confirm({
      title: `Archive ${person.name}?`,
      description: <>
        {[
          "They can no longer be booked. Past appointments stay on the calendar.",
          theirServices.length ? `They'll be removed from ${plural(theirServices.length, "service")}.` : "",
          orphaned.length ? `${orphaned.map((s) => s.name).join(", ")} will have no staff until you assign someone.` : "",
        ].join(" ")}
        {access ? <ArchiveAccess access={access} onChange={(next) => { endAccess = next; }} /> : null}
      </>,
      confirmLabel: "Archive",
      destructive: true,
    });
    if (confirmed) await run(async () => {
      const { archivedAt } = await archiveStaff({ staffId: person._id });
      const undo = {
        label: "Undo",
        run: () => updateStaff({ staffId: person._id, status: "active", expectedArchivedAt: archivedAt }),
      };
      if (!access || !endAccess) return archiveNotice.show(`${person.name} archived`, undo);
      try {
        if (access.staffGrant) await setStaffGrant({ email: access.email, role: null, branchIds: [], expectedGrant: access.staffGrant });
        if (access.marketingGrant) {
          const { email, ...expectedGrant } = access.marketingGrant;
          await setMarketingGrant({ email, role: null, expectedGrant });
        }
      } catch (err) {
        archiveNotice.show(`${person.name} archived`, undo);
        setError(`${person.name} is archived but still has access. ${errorText(err, "Remove it in Settings → Team.")}`);
        return;
      }
      // Undo brings back the therapist, not the sign-in: access is only ever given in Team.
      archiveNotice.show(`${person.name} archived, access removed`, { ...undo, label: "Undo archive" });
    }, "Could not archive.");
  }

  async function archiveOffering(service: Service) {
    const upcoming = await convex.query(api.services.admin.countUpcomingAppointments, { serviceId: service._id });
    const confirmed = await confirm({
      title: `Archive ${service.name}?`,
      description: `It will no longer be bookable.${upcoming ? ` ${plural(upcoming, "upcoming appointment")} stay booked.` : ""}`,
      confirmLabel: "Archive",
      destructive: true,
    });
    if (confirmed) await run(() => archiveService({ serviceId: service._id }), "Could not archive.");
  }

  return (
    <section className="max-sm:-mx-4">
      {section === "staff" ? <Toast current={archiveNotice.current} busy={archiveNotice.busy} error={archiveNotice.error} run={archiveNotice.run} dismiss={archiveNotice.dismiss} /> : null}
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 pb-3">
        <p className="min-w-0 basis-full text-sm text-muted-foreground lg:basis-auto lg:flex-1">
          {section === "staff" ? (
            <>
              Resort-wide therapist profiles and working hours.{" "}
              {canManageTeam ? (
                <>Staff logins and access are managed in <Link className="font-medium text-foreground underline underline-offset-2" href={adminSettingsTabPath("team")}>Settings → Team</Link>.</>
              ) : (
                "Staff logins and access are managed by the owner in Settings → Team."
              )}
            </>
          ) : (
            "What guests can book, how long it takes, and who can do it."
          )}
        </p>
        {!bulk ? (
          <Input
            type="search"
            aria-label={section === "staff" ? "Search staff" : "Search services"}
            placeholder={section === "staff" ? "Search name or role…" : "Search name, category or staff…"}
            value={search[section]}
            onChange={(event) => {
              const value = event.target.value;
              setSearch((current) => ({ ...current, [section]: value }));
            }}
            className="min-h-11 w-full min-w-0 sm:w-56 lg:min-h-9"
          />
        ) : null}
        {section === "services" ? (
          <ToggleGroup variant="segmented" tone="subtle" sizing="fit" value={view} onValueChange={(next) => void switchView(next)} aria-label="Services view">
            <ToggleGroupItem value="list">List</ToggleGroupItem>
            <ToggleGroupItem value="matrix">Who does what</ToggleGroupItem>
            <ToggleGroupItem value="prices">Prices</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        {archivedCount && !bulk ? (
          <Button
            size="sm"
            variant={showArchived ? "secondary" : "ghost"}
            className={cn(!showArchived && "max-sm:-ms-3")}
            aria-pressed={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            Show archived ({archivedCount})
          </Button>
        ) : null}
        {section === "staff" ? (
          <DisabledReason reason={!hasActiveStaff && "Add staff first."}>
            <Button size="sm" variant="ghost" disabled={!hasActiveStaff} onClick={() => setBulkTimeOff(true)}>
              <CalendarOff aria-hidden className="size-4" />
              Add time off
            </Button>
          </DisabledReason>
        ) : null}
        <DisabledReason reason={section === "services" && !hasActiveStaff && "Add staff first: every service needs someone to perform it."}>
          <Button
            size="sm"
            variant={bulk ? "ghost" : "default"}
            className={cn(bulk && "max-sm:-ms-3")}
            disabled={section === "services" && !hasActiveStaff}
            onClick={() => setEditing(section === "staff" ? { kind: "staff" } : { kind: "service" })}
          >
            <PlusIcon aria-hidden className="size-4" />
            {section === "staff" ? "Add staff" : "Add service"}
          </Button>
        </DisabledReason>
      </div>
      {error ? (
        <Alert variant="destructive" layout="strip">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {section === "services" && view === "matrix" ? (
        <ServiceStaffMatrix
          services={services.filter((s) => s.status === "active")}
          staff={staff.filter((s) => s.status === "active")}
          onDirtyChange={setViewDirty}
        />
      ) : section === "services" && view === "prices" ? (
        <ServicePrices services={services.filter((s) => s.status === "active")} onDirtyChange={setViewDirty} />
      ) : (
        <ul className="divide-y divide-border">
          {section === "staff"
            ? matchingStaff.map((s) => (
                  <Row
                    key={s._id}
                    archived={s.status === "archived"}
                    leading={<StaffListPhotoButton staff={s} onError={setError} />}
                    title={s.name}
                    // The profile (pay and level) is the owner's, while staff pay is switched on.
                    titleHref={caps.staffPay ? adminStaffProfilePath(s._id) : undefined}
                    subtitle={`${s.role} · ${hoursSummary(s)}`}
                    onEdit={() => setEditing({ kind: "staff", staff: s })}
                    onArchive={() => archivePerson(s)}
                    onRestore={() => run(() => updateStaff({ staffId: s._id, status: "active" }), "Could not restore.")}
                  />
                ))
            : matchingServices.map((s) => (
                  <Row
                    key={s._id}
                    archived={s.status === "archived"}
                    leading={<ServiceThumbZoom service={s} className="size-10" />}
                    title={s.name}
                    subtitle={`${s.category} · ${durationList(s)}${s.bufferMin ? ` + ${s.bufferMin} min turnaround` : ""} · ${priceSpan(s, (amount) => formatMoney(amount, s.currency))} · ${s.staffIds.map((id) => staffNames.get(id) ?? "?").join(", ") || "No staff"}`}
                    {...(hasDurations(s) ? {
                      badge: <StatusBadge tone="neutral" label={`${serviceOptions(s).length} durations`} />,
                      extra: <ServiceOptionPills service={s} />,
                    } : {})}
                    onEdit={() => setEditing({ kind: "service", service: s })}
                    onArchive={() => archiveOffering(s)}
                    onRestore={() => run(() => updateService({ serviceId: s._id, status: "active" }), "Could not restore.")}
                  />
                ))}
          {visibleCount === 0 ? (
            <li className="grid justify-items-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground">
              {needle ? (
                <>
                  <span>No {section} match “{search[section].trim()}”.</span>
                  <Button size="sm" variant="ghost" onClick={() => setSearch((current) => ({ ...current, [section]: "" }))}>Clear search</Button>
                </>
              ) : rows.length
                ? `Every ${section === "staff" ? "staff member" : "service"} is archived.`
                : section === "staff"
                  ? "No staff yet. Add the people who perform services."
                  : hasActiveStaff
                    ? "No services yet. Add what guests can book."
                    : "No services yet. Add staff first, then the services they perform."}
            </li>
          ) : null}
        </ul>
      )}

      {section === "staff" ? <div className="px-4"><HistoryDisclosure hint="time off, including removed entries">
        <RecordHistoryPanel entityType="timeOff" title="All staff time off history" />
      </HistoryDisclosure></div> : null}
      {bulkTimeOff ? (
        <BulkTimeOffDialog staff={staff.filter((s) => s.status === "active")} onClose={() => setBulkTimeOff(false)} />
      ) : null}
      {editing?.kind === "staff" ? (
        <StaffDialog key={editing.staff?._id ?? "new"} staff={staff.find((person) => person._id === editing.staff?._id) ?? editing.staff} team={staff} onClose={() => setEditing(null)} />
      ) : null}
      {editing?.kind === "service" ? (
        <ServiceDialog
          key={editing.service?._id ?? "new"}
          service={editing.service}
          latest={services.find((s) => s._id === editing.service?._id)}
          staff={staff.filter((s) => s.status === "active")}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

function Row({
  leading,
  title,
  titleHref,
  subtitle,
  badge,
  extra,
  archived,
  onEdit,
  onArchive,
  onRestore,
}: {
  leading: ReactNode;
  title: string;
  titleHref?: Href;
  subtitle: string;
  badge?: ReactNode;
  extra?: ReactNode;
  archived: boolean;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      {/* Only the picture fades: faded text would fail contrast. The badge says it's archived. */}
      <span className={cn("shrink-0", archived && "opacity-50 grayscale")}>{leading}</span>
      <div className="min-w-0 flex-1">
        {/* On a phone the badges and details wrap below the name rather than cutting it short. */}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-foreground sm:flex-nowrap">
          <span className="min-w-0 [overflow-wrap:anywhere] sm:truncate">
            {titleHref ? <Link href={titleHref} className="underline-offset-2 hover:underline focus-visible:underline">{title}</Link> : title}
          </span>
          {badge}
          {archived ? <StatusBadge tone="muted" label="Archived" /> : null}
        </p>
        <p className="text-xs text-muted-foreground break-words sm:truncate">{subtitle}</p>
        {extra}
      </div>
      <Button size="icon" variant="ghost" className="size-9" onClick={onEdit} aria-label={`Edit ${title}`}>
        <Pencil aria-hidden className="size-4" />
      </Button>
      {archived ? (
        <Button size="sm" variant="ghost" onClick={onRestore}>
          <ArchiveRestore aria-hidden className="size-4" />
          Restore
        </Button>
      ) : (
        <Button size="icon" variant="ghost" className="size-9" onClick={onArchive} aria-label={`Archive ${title}`}>
          <Archive aria-hidden className="size-4" />
        </Button>
      )}
    </li>
  );
}

/** Each length and price of a service with several, the default marked. */
function ServiceOptionPills({ service }: { service: Service }) {
  return (
    <ul aria-label={`${service.name} durations`} className="mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5">
      {serviceOptions(service).map((option) => (
        <li key={option.durationMin} className="text-xs tabular-nums text-muted-foreground">
          <span className="font-medium text-foreground">{option.durationMin} min</span> {formatMoney(option.price, service.currency)}
          {option.durationMin === service.durationMin ? " · default" : ""}
        </li>
      ))}
    </ul>
  );
}

/** Fields side by side, one under the other as soon as the text is too large for that. */
const PAIRS = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-3";

function Field({ label, htmlFor, children, className }: { label: string; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid gap-2", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

const shiftText = (row: Shift) => `${row.start}–${row.end}`;
const breakText = (row: Break) => `${row.label || "Break"} ${shiftText(row)}`;

/** One part of some days, days with the same rows together: "Mon, Tue 09:00–18:00; Sat off". */
function daysText(rows: readonly { weekday: number; part: WeekClash["part"]; day: Week }[]) {
  const same = new Map<string, number[]>();
  for (const { weekday, part, day } of rows) {
    const hours = day.workingHours.map(shiftText).join(", ") || "off", rest = day.breaks.map(breakText).join(", ");
    const text = part === "hours" ? hours : part === "break" ? rest || "no break" : hours === "off" ? hours : [hours, rest].filter(Boolean).join(", ");
    same.set(text, [...(same.get(text) ?? []), weekday]);
  }
  return [...same].map(([text, days]) => `${days.length === 7 ? "Every day" : days.map((day) => WEEKDAYS[day]).join(", ")} ${text}`).join("; ");
}

const CLASH_LABELS: Record<WeekClash["part"], string> = { hours: "Working hours", break: "Break", day: "Working days" };

/** What the form holds about a person. The week has its own rule, day by day (staff-week). */
function staffFields(staff?: Staff) {
  return {
    name: staff?.name ?? "",
    role: staff?.role ?? "",
    // Older profiles keep their hex colour until someone picks a preset.
    color: staff?.color ?? "green",
    /** The saved photo's address; "new" once one is chosen here. */
    photo: staff?.avatarUrl ?? "",
  };
}
type StaffFields = ReturnType<typeof staffFields>;
type StaffField = keyof StaffFields;

const STAFF_LABELS: Record<StaffField, string> = { name: "Name", role: "Role", color: "Colour", photo: "Photo" };

/** The form edits one shift and one break for the chosen days; anything richer is kept as-is. */
function isSimpleSchedule(staff?: Staff) {
  if (!staff) return true;
  const distinct = (values: string[]) => new Set(values).size;
  const workDays = staff.workingHours.map((row) => row.weekday);
  const breakDays = staff.breaks.map((row) => row.weekday);
  return (
    distinct(staff.workingHours.map((row) => `${row.start}-${row.end}`)) <= 1 &&
    distinct(workDays.map(String)) === workDays.length &&
    distinct(staff.breaks.map((row) => `${row.start}-${row.end}-${row.label}`)) <= 1 &&
    (breakDays.length === 0 || [...breakDays].sort().join() === [...workDays].sort().join())
  );
}

/** `team`: everybody, for the names of who takes bookings over. */
function StaffDialog({ staff, team, onClose }: { staff?: Staff; team: readonly Person[]; onClose: () => void }) {
  const canManageTeam = useStaffAccess().capabilities.manageTeam;
  const createStaff = useMutation(api.services.commands.createStaff.createStaff);
  const updateStaff = useMutation(api.services.commands.updateStaff.updateStaff);
  const linkSignIn = useMutation(api.services.intake.setFulfillmentAccount);
  const [signIn, setSignIn] = useState("");
  const saveTimeOff = useSaveTimeOff();
  // What the form opened with: the time pickers keep its minute steps.
  const [opened] = useState(() => staffFields(staff));
  const [openedWeek] = useState(() => planWeek(openWeek(staff ?? NEW_WEEK), staff ?? NEW_WEEK));
  // A new person has nothing saved yet, so the form compares with what it opened with.
  const live = staff ? staffFields(staff) : opened;
  const form = useLiveDraft<StaffFields>(live, staff?.updatedAt ?? 0);
  const { draft, set } = form;
  // Hours and breaks, compared day by day (staff-week). Untouched, the week shown is the one stored now.
  const stored: Week = staff ?? NEW_WEEK;
  const [weekDraft, setWeekDraft] = useState<WeekDraft | null>(null);
  const plan = planWeek(weekDraft ?? openWeek(stored), stored);
  const weekClashes = plan.clashes;
  const weekChanged = weekClashes.length > 0 || !sameWeek(plan.week, stored);
  const shown = shownWeek(plan.week);
  // The form edits one shift and one daily break applied to the chosen days.
  const simpleSchedule = isSimpleSchedule(staff) || weekDraft !== null;
  const days = new Set(shown.days);
  const change = (patch: Partial<WeekEdit>) => setWeekDraft((current) => editWeek(current ?? openWeek(stored), stored, patch));
  const setShift = (patch: Partial<Shift>) => change({ shift: { ...plan.shift, ...patch } });
  const setRest = (patch: Partial<typeof plan.rest>) => change({ rest: { ...plan.rest, ...patch } });
  const settle = (keep: "mine" | "theirs") => { if (weekClashes.length) setWeekDraft((current) => current && settleWeek(current, stored, keep)); };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Set once a new person is saved, so retrying a failed time off updates them instead of adding them again.
  const [createdId, setCreatedId] = useState<Id<"staff"> | null>(null);
  const [createdAs, setCreatedAs] = useState("");
  const photo = usePhotoDraft(staff?.avatarUrl);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [offTyped, setOffTyped] = useState(false);
  // Time off saved over bookings: who takes them over, before the window closes.
  const [offSaved, setOffSaved] = useState<SavedTimeOff | null>(null);
  const calendarT = useTranslations("Commerce.calendar");

  // Closing mid-save would hide whether the save (and its photo upload) went through.
  const busy = saving || photoBusy;
  const typed = JSON.stringify([draft, plan.week]);
  const unsaved = createdAs ? typed !== createdAs : form.mine.length > 0 || weekChanged || photo.changed;
  const { confirmDiscard } = useUnsavedGuard(!offSaved && (unsaved || signIn !== "" || offTyped));
  const close = async () => { if (!busy && await confirmDiscard()) onClose(); };

  const say = (key: StaffField, values: StaffFields) => {
    if (key === "color") return isCalendarColorKey(values.color) ? calendarT(`colours.${values.color}`) : calendarT("currentColour");
    if (key === "photo") return values.photo ? "a new photo" : "no photo";
    return values[key];
  };
  const useTheirs = () => {
    if (form.clash.includes("photo")) photo.reset();
    form.takeTheirs();
    settle("theirs");
    setError("");
  };
  const differences = [
    ...form.clash.map((key) => ({ label: STAFF_LABELS[key], theirs: say(key, live), mine: say(key, draft) })),
    ...(["day", "hours", "break"] as const).flatMap((part) => {
      const rows = weekClashes.filter((clash) => clash.part === part);
      const text = (whose: "theirs" | "mine") => daysText(rows.map((row) => ({ weekday: row.weekday, part, day: row[whose] })));
      return rows.length ? [{ label: CLASH_LABELS[part], theirs: text("theirs"), mine: text("mine") }] : [];
    }),
  ];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (weekClashes.length) {
      setError("Someone else changed the same day. Choose which to keep, then save.");
      showClash();
      return;
    }
    const profile = { name: draft.name.trim(), role: draft.role.trim(), color: draft.color };
    const schedule = plan.week;
    const off = readTimeOff(new FormData(event.currentTarget));
    const offFrom = off.from;
    const offRange = timeOffRange(off);
    // Check before saving anything, so a bad range can't leave a half-saved new person behind.
    const offProblem = offFrom ? timeOffRangeProblem(offRange) : null;
    if (offProblem) {
      setError(offProblem);
      return;
    }
    const timeOff = async (staffId: Id<"staff">) => {
      const saved = await saveTimeOff({ staffIds: [staffId], ...offRange, label: off.label || "Time off" });
      if (saved.people.some((one) => one.conflicts.length)) setOffSaved(saved);
      else onClose();
    };
    setSaving(true);
    setError("");
    try {
      const existingId = staff?._id ?? createdId;
      // Profile and hours first: saving them again is harmless, so a retry after a
      // failed time-off insert can't duplicate the time off.
      // No photo argument keeps the current photo, including one set by URL.
      const saveStaff = async (avatarStorageId?: Id<"_storage"> | null) => {
        if (staff) {
          // Only what this person changed is sent: hours nobody touched here can never put an old roster back.
          // The two lists hold every day: a colleague's days as they are now, mine as edited (planWeek).
          const changed = new Set(form.mine);
          const moved = (key: keyof Week) => !sameWeek({ workingHours: [], breaks: [], [key]: schedule[key] }, { workingHours: [], breaks: [], [key]: stored[key] });
          const args = {
            ...(changed.has("name") ? { name: profile.name } : {}),
            ...(changed.has("role") ? { role: profile.role } : {}),
            ...(changed.has("color") ? { color: profile.color } : {}),
            ...(moved("workingHours") ? { workingHours: schedule.workingHours } : {}),
            ...(moved("breaks") ? { breaks: schedule.breaks } : {}),
            ...(avatarStorageId === undefined ? {} : { avatarStorageId }),
          };
          if (Object.keys(args).length) {
            await form.send(Object.fromEntries(form.mine.map((key) => [key, draft[key]])) as Partial<StaffFields>,
              () => updateStaff({ staffId: staff._id, ...args, expectedUpdatedAt: form.revision }));
            // Stored now. Anything edited while it was saving goes on from there.
            setWeekDraft((current) => current === weekDraft ? null : current && { opened: schedule, mine: schedule, edit: current.edit });
          }
          return staff._id;
        }
        if (existingId) {
          await updateStaff({ staffId: existingId, ...profile, ...schedule, avatarStorageId });
          setCreatedAs(typed);
          return existingId;
        }
        const staffId = await createStaff({ ...profile, ...schedule, avatarStorageId: avatarStorageId ?? undefined });
        setCreatedId(staffId);
        setCreatedAs(typed);
        return staffId;
      };
      const staffId = await photo.save(saveStaff);
      if (!staff && signIn) await linkSignIn({ staffId, email: signIn });
      if (offFrom) await timeOff(staffId);
      else onClose();
    } catch (err) {
      setError(errorText(err, "Could not save."));
      showClash();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && void close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{staff ? `Edit ${staff.name}` : "Add staff"}</DialogTitle>
          <DialogDescription>Resort time (Bangkok). Breaks and time off block bookings automatically.</DialogDescription>
        </DialogHeader>
        {offSaved ? <TimeOffSaved saved={offSaved} staff={team} onClose={onClose} /> : <form onSubmit={submit} className="grid gap-4">
          {differences.length && !saving ? (
            <ConflictNotice onReload={() => { form.keepMine(); settle("mine"); setError(""); }} onTakeTheirs={useTheirs} differences={differences}>
              Someone else changed this while you were editing. Choose which to keep.
            </ConflictNotice>
          ) : null}
          <div className={PAIRS}>
            <Field label="Name" htmlFor="st-name">
              <Input id="st-name" name="name" value={draft.name} onChange={(event) => set("name", event.target.value)} required />
            </Field>
            <Field label="Role" htmlFor="st-role">
              <Input id="st-role" name="role" value={draft.role} onChange={(event) => set("role", event.target.value)} placeholder="Massage therapist" required />
            </Field>
          </div>
          {staff && canManageTeam ? <>
            <StaffSignIn staffId={staff._id} name={staff.name} />
            {staff.status === "active" ? <fieldset className="grid min-w-0 gap-2 border-t border-border pt-4">
              <legend className="float-left text-sm font-medium">Work messages on LINE</legend>
              <LineLinkPanel ownerType="staff" ownerId={staff._id} />
            </fieldset> : null}
          </> : null}
          {!staff && canManageTeam ? <SignInPicker value={signIn} onChange={setSignIn} disabled={saving} /> : null}
          <div className="grid gap-2">
            <p className="text-sm font-medium">{calendarT("calendarColour")}</p>
            <CalendarColorPicker label={calendarT("calendarColour")} value={draft.color} onChange={(next) => next && set("color", next)} disabled={saving} />
            <p className="text-xs text-muted-foreground">{calendarT("staffColourHelp")}</p>
          </div>
          <div className="grid justify-items-start gap-2">
            <p className="text-sm font-medium">Photo (optional)</p>
            <StaffAvatarPhotoButton
              label
              staff={{
                name: staff?.name ?? "",
                color: draft.color,
                avatarUrl: photo.url,
              }}
              avatarClassName="size-14"
              disabled={saving}
              onPhoto={(blob) => { photo.choose(blob); set("photo", "new"); }}
              onRemove={() => { photo.remove(); set("photo", ""); }}
              onError={setPhotoError}
              onBusyChange={setPhotoBusy}
            />
            {photoError ? (
              <p role="alert" className="text-sm text-destructive">{photoError}</p>
            ) : photo.changed ? (
              <p className="text-xs text-muted-foreground">
                {photo.removing ? "The photo is removed when you save." : "The new photo is saved when you save."}
              </p>
            ) : null}
          </div>
          {simpleSchedule ? (
            <>
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-sm font-medium">Working days</legend>
                {/* One row on a phone; large text takes two. The tick says it, so the days at work aren't five filled buttons. */}
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,2rem),1fr))] gap-y-1">
                  {WEEKDAYS.map((label, weekday) => (
                    <Button
                      key={label}
                      type="button"
                      size="sm"
                      variant="ghost"
                      className={cn("h-auto min-h-14 min-w-0 flex-col gap-1 px-0 pointer-coarse:min-w-0", !days.has(weekday) && "font-normal text-muted-foreground")}
                      aria-pressed={days.has(weekday)}
                      onClick={() => setWeekDraft((current) => toggleDay(current ?? openWeek(stored), stored, weekday))}
                    >
                      {label}
                      {days.has(weekday) ? <Check aria-hidden className="size-4" /> : <Minus aria-hidden className="size-4" />}
                    </Button>
                  ))}
                </div>
              </fieldset>
              <div className={PAIRS}>
                <Field label="Starts" htmlFor="st-start">
                  <TimePicker id="st-start" label="Shift start" name="start" minuteStep={15} defaultValue={openedWeek.shift.start} value={plan.shift.start} onValueChange={(start) => setShift({ start })} required />
                </Field>
                <Field label="Ends" htmlFor="st-end">
                  <TimePicker id="st-end" label="Shift end" name="end" minuteStep={15} defaultValue={openedWeek.shift.end} value={plan.shift.end} onValueChange={(end) => setShift({ end })} required />
                </Field>
              </div>
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" className="size-4 accent-foreground" checked={plan.rest.on} onChange={(e) => setRest({ on: e.target.checked })} />
                Daily break
              </label>
              {plan.rest.on ? (
                <div className={PAIRS}>
                  <Field label="Label" htmlFor="st-break-label" className="max-sm:col-span-full">
                    <Input id="st-break-label" name="breakLabel" value={plan.rest.label} onChange={(event) => setRest({ label: event.target.value })} required />
                  </Field>
                  <Field label="From" htmlFor="st-break-start">
                    <TimePicker id="st-break-start" label="Break start" name="breakStart" minuteStep={15} defaultValue={openedWeek.rest.start} value={plan.rest.start} onValueChange={(start) => setRest({ start })} required />
                  </Field>
                  <Field label="To" htmlFor="st-break-end">
                    <TimePicker id="st-break-end" label="Break end" name="breakEnd" minuteStep={15} defaultValue={openedWeek.rest.end} value={plan.rest.end} onValueChange={(end) => setRest({ end })} required />
                  </Field>
                </div>
              ) : null}
              {shown.differs.length && !weekClashes.length ? (
                <p className="text-sm text-muted-foreground">
                  Different on {daysText(shown.differs.map((weekday) => ({ weekday, part: "day" as const, day: dayOf(plan.week, weekday) })))}. Those days stay as they are.
                </p>
              ) : null}
            </>
          ) : (
            <p className="border-t border-border pt-3 text-sm text-muted-foreground">
              {hoursSummary(staff!)}. This custom schedule is kept as-is; it can&apos;t be edited in this form.
            </p>
          )}
          {staff ? <>
            <HistoryDisclosure>
              <RecordHistoryPanel entityType="staff" entityId={staff._id} title={`${staff.name} history`} />
            </HistoryDisclosure>
            <TimeOffList staff={staff} team={team} />
          </> : null}
          <fieldset className="grid gap-3 border-t border-border pt-4">
            <legend className="float-left text-sm font-medium">Add time off (optional)</legend>
            <TimeOffFields idPrefix="st-off" onTyped={setOffTyped} />
          </fieldset>
          {simpleSchedule && days.size === 0 ? <p className="text-sm text-muted-foreground">Pick at least one working day to save.</p> : null}
          {createdId ? (
            <p className="text-sm text-muted-foreground">Staff member added. Fix what is left and save again, or cancel to skip it.</p>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => void close()} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || (simpleSchedule && days.size === 0)}>
              {saving ? <Spinner className="text-current" /> : null}
              Save
            </Button>
          </DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>
  );
}

export function TimeOffList({ staff, team }: { staff: Staff; team: readonly Person[] }) {
  const [range, setRange] = useState<"upcoming" | "past">("upcoming");
  const { results: rows, status, loadMore } = usePaginatedQuery(
    api.services.admin.listTimeOffPage, { staffId: staff._id, range }, { initialNumItems: 20 },
  );
  const removeTimeOff = useMutation(api.services.commands.removeTimeOff.removeTimeOff);
  const [editing, setEditing] = useState<TimeOff | null>(null);
  const [error, setError] = useState("");
  const toast = useToast();
  const undoSave = useMutation(api.services.commands.undoTogether.undoTogether);
  const say = ({ key, message }: Pick<TimeOffDone, "key" | "message">) => toast.show(message, { label: "Undo", run: () => undoSave({ key }) });

  async function remove(row: TimeOff) {
    setError("");
    const key = crypto.randomUUID();
    try {
      await removeTimeOff({ key, timeOffId: row._id, expected: seen(row) });
      say({ key, message: removedWords(row) });
    } catch (err) {
      setError(errorText(err, "Could not remove time off."));
    }
  }

  return (
    <section className="grid gap-2 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Time off</h3>
        <div className="flex gap-1" role="group" aria-label="Time off dates">
          <Button type="button" size="sm" variant={range === "upcoming" ? "secondary" : "ghost"} aria-pressed={range === "upcoming"} onClick={() => setRange("upcoming")}>Upcoming</Button>
          <Button type="button" size="sm" variant={range === "past" ? "secondary" : "ghost"} aria-pressed={range === "past"} onClick={() => setRange("past")}>Past</Button>
        </div>
      </div>
      {status === "LoadingFirstPage" ? (
        <div role="status" aria-label="Loading time off">
          <Skeleton className="h-12 w-full" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{status === "Exhausted" ? (range === "past" ? "No past time off recorded." : "None scheduled.") : "No time off in this page. Load more to continue."}</p>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {rows.map((row) => (
            <li key={row._id} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{row.label}</p>
                <p className="truncate text-xs text-muted-foreground">{formatTimeOff(row)}</p>
              </div>
              <Button type="button" size="icon" variant="ghost" className="size-9" onClick={() => setEditing(row)} aria-label={`Edit ${row.label}`}>
                <Pencil aria-hidden className="size-4" />
              </Button>
              <Button type="button" size="icon" variant="ghost" className="size-9" onClick={() => remove(row)} aria-label={`Remove ${row.label}`}>
                <Trash2 aria-hidden className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button type="button" variant="ghost" size="sm" disabled={status === "LoadingMore"} onClick={() => loadMore(20)}>
          {status === "LoadingMore" ? "Loading…" : "Load more time off"}
        </Button>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <ToastLine {...toast} />
      {editing ? <TimeOffDialog key={editing._id} timeOff={editing} team={team} onDone={say} onClose={() => setEditing(null)} /> : null}
    </section>
  );
}

/** What the screen shows of a time off, so the server refuses to change or remove a newer one. */
const seen = ({ start, end, label }: TimeOff) => ({ start, end, label });

/** What the window did, for the page it was over: says `message` with Undo of `key` (undoTogether), and who wanted the time that came free. */
export type TimeOffDone = { key: string; message: string; freed: readonly Freed[] };
const removedWords = (row: TimeOff) => `Removed “${row.label}” time off.`;

/** Changes or removes one time off. Changed over somebody's bookings, it stays open with who needs somebody else then, as after adding. */
export function TimeOffDialog({ timeOff: initialTimeOff, team, onDone, onClose }: { timeOff: TimeOff; team: readonly Person[]; onDone: (done: TimeOffDone) => void; onClose: () => void }) {
  const [timeOff] = useState(initialTimeOff), staff = team.find((one) => one._id === timeOff.staffId);
  const change = useChangeTimeOff();
  const removeTimeOff = useMutation(api.services.commands.removeTimeOff.removeTimeOff);
  const [saved, setSaved] = useState<SavedTimeOff | null>(null);
  const [pending, setPending] = useState<"save" | "remove" | null>(null);
  // Set synchronously, so a double tap can't send two writes before `pending` re-renders.
  const busy = useRef(false);
  const [error, setError] = useState("");
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typed && !saved);
  const close = async () => { if (!busy.current && await confirmDiscard()) onClose(); };

  /** `action` answers what it did, or null when there is more to show in here. */
  async function act(kind: "save" | "remove", action: () => Promise<Omit<TimeOffDone, "freed"> | null>) {
    if (busy.current) return;
    busy.current = true;
    setPending(kind);
    setError("");
    try {
      const done = await action();
      if (!done) return;
      onClose();
      onDone({ ...done, freed: [{ staffId: timeOff.staffId, from: timeOff.start, to: timeOff.end }] });
    } catch (err) {
      // The dialog stays open with the edits in place, so Save can be tried again.
      setError(errorText(err, kind === "save" ? "Could not save." : "Could not remove time off."));
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  // An ordinary edit saves on Save: the form already shows what changes, and the server
  // rejects it if someone else changed this time off first (`expected`).
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // This dialog can open from inside the staff form; React events bubble through portals.
    event.stopPropagation();
    if (busy.current) return;
    const input = readTimeOff(new FormData(event.currentTarget));
    const next = { ...timeOffRange(input), label: input.label || "Time off" };
    const problem = timeOffRangeProblem(next);
    if (problem) { setError(problem); return; }
    await act("save", async () => {
      const changed = await change({ timeOffId: timeOff._id, ...next, expected: seen(timeOff) });
      if (!changed.people.some((one) => one.conflicts.length)) return { key: changed.key, message: `Changed “${next.label}” time off.` };
      setSaved(changed);
      return null;
    });
  }

  async function remove() {
    await act("remove", async () => {
      const key = crypto.randomUUID();
      await removeTimeOff({ key, timeOffId: timeOff._id, expected: seen(timeOff) });
      return { key, message: removedWords(timeOff) };
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && void close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit time off{staff ? ` · ${staff.name}` : ""}</DialogTitle>
          <DialogDescription className={saved ? "sr-only" : undefined}>{formatTimeOff(timeOff)}</DialogDescription>
        </DialogHeader>
        {saved ? <TimeOffSaved saved={saved} staff={team} onClose={onClose} /> : <form onSubmit={submit} className="grid gap-4">
          <TimeOffFields idPrefix="to-edit" defaults={{ ...timeOffInput(timeOff), label: timeOff.label }} required onTyped={setTyped} />
          <HistoryDisclosure>
            <RecordHistoryPanel entityType="timeOff" entityId={timeOff._id} title="Time off history" />
          </HistoryDisclosure>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter className="sm:justify-between">
            <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={remove} disabled={pending !== null}>
              {pending === "remove" ? <Spinner className="text-current" /> : <Trash2 aria-hidden className="size-4" />}
              Remove
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => void close()} disabled={pending !== null}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending !== null}>
                {pending === "save" ? <Spinner className="text-current" /> : null}
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>
  );
}
