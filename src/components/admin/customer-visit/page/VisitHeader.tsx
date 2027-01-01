import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useQuery } from "convex/react";
import { CalendarPlus, Camera, ClipboardList, MessageCircle, NotebookPen, TriangleAlert, type LucideIcon } from "lucide-react";
import { Suspense, useEffect, useMemo, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { initials } from "@/components/admin/customers/customer-ui";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { DISCARD_CHANGES, UnsavedScope } from "@/hooks/use-unsaved-guard";
import { staffTime } from "@/shared/format/dates";
import { CameraPanel } from "../files/pieces/LazyCamera";
import { lazyPart } from "../load/lazy-part";
import { useAboutToday } from "../load/use-about-today";
import LinkCustomer from "../list/LinkCustomer";
import { StepFrameContext } from "../steps/frame";
import HandOverButton from "../steps/hand-over/HandOverButton";
import { useHandOver } from "../steps/hand-over/lock";
import type { VisitData } from "../types";
import { whenIdle } from "../load/when-idle";
import { VISIT_PARTS } from "./parts";
import { useShortcuts } from "./use-shortcuts";
import { day, visitBadge } from "./visit-status";

const NoteStep = lazyPart(() => import("../massage/NoteStep"));

type Customer = { id: Id<"customers">; name: string; canContact: boolean; notes: string | null } | null;
type Props = {
  customer: Customer;
  /** Null for a customer without a visit, or none this person may see: then it is who they are, Contact and Book. */
  visit: VisitData | null; warnings: number | null; permissions: readonly CustomerPermission[];
  /** What is open over the page; the page keeps it, so the Visit tab can open a form too. */
  panel: Panel | null;
  /** `only`: just when that one is still open, for what is done late (a slow save). */
  onPanel: (panel: Panel | null, only?: Panel | null) => void;
  /** Opens the visit's note step; absent when the note opens over the page instead. */
  onNoteStep?: () => void;
  /** A phone's dock: Photo, Form and Note are drawn there, within reach of a thumb. */
  dock?: HTMLElement | null;
  /** No visit today: `visit` is their last one, which the line under the name says. */
  away?: boolean;
};
export type Panel = { kind: "book" } | { kind: "camera" } | { kind: "warnings" } | { kind: "contact" } | { kind: "forms" } | { kind: "form"; formKey: string } | { kind: "note" };

/** A button that is an icon alone until the header has room for its word. */
const BRIEF = "@max-4xl:w-11 @max-4xl:px-0";

/** Who, what, the note on file, warnings and the quick actions this person has: above every tab. */
export default function VisitHeader({ customer, visit, warnings, permissions, panel: kept, onPanel: setPanel, onNoteStep, dock, away }: Props) {
  const can = (permission: CustomerPermission) => permissions.includes(permission);
  // Handed over from the sheet: the customer filled it in on the locked screen, so it doesn't stay open here.
  const handed = !!useHandOver();
  const panel = handed ? null : kept;
  useEffect(() => { if (handed && kept) setPanel(null); }, [handed, kept, setPanel]);
  const at = visit && visit.start !== null ? staffTime(visit.start) : null;
  const when = !visit || visit.today ? at : [day(visit.date), at].filter(Boolean).join(", ");
  const closed = visit?.status === "cancelled" || visit?.status === "no_show";
  // Fetched while the page is idle, so the first tap on a photo button opens at once.
  const mayShoot = !!visit?.today && !!customer && can("photoAdd");
  useEffect(() => {
    if (mayShoot) return whenIdle(CameraPanel.preload);
  }, [mayShoot]);
  const actions: { key: string; label: string; short: string; icon: LucideIcon; brief?: boolean; run: () => void }[] = !customer ? [] : [
    ...(can("book") && customer.canContact ? [{ key: "c", label: "Call or message", short: "Contact", icon: MessageCircle, brief: true, run: () => setPanel({ kind: "contact" }) }] : []),
    ...(can("book") ? [{ key: "b", label: visit ? "Book next visit" : "Book a visit", short: "Book", icon: CalendarPlus, brief: true, run: () => setPanel({ kind: "book" }) }] : []),
    ...(visit && can("photoAdd") ? [{ key: "p", label: "Photo", short: "Photo", icon: Camera, run: () => setPanel({ kind: "camera" }) }] : []),
    ...(visit?.today && (can("forms") || can("healthAdd")) ? [{ key: "f", label: "Form", short: "Form", icon: ClipboardList, run: () => setPanel({ kind: "forms" }) }] : []),
    ...(visit?.today && !closed && can("note") ? [{ key: "n", label: "Note", short: "Note", icon: NotebookPen, run: onNoteStep ?? (() => setPanel({ kind: "note" })) }] : []),
  ];
  useShortcuts(Object.fromEntries(actions.filter((action) => action.key !== "c" && action.key !== "b")
    .map((action) => [action.key, () => document.querySelector<HTMLElement>(`[data-quick][data-key="${action.key}"]`)?.focus()])));
  const top = dock ? actions.filter((action) => action.brief) : actions;
  const below = actions.filter((action) => !action.brief);
  const close = () => setPanel(null, panel);
  const confirm = useConfirm();
  // Closing the sheet would drop what is typed in it, so it asks first. What is open on the page behind it stays.
  const [typed] = useState(() => new Set<object>());
  const leave = async () => { if (!typed.size || await confirm(DISCARD_CHANGES)) close(); };
  const sheet = panel?.kind === "forms" || panel?.kind === "form" || panel?.kind === "note";
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const name = customer?.name ?? visit?.bookedName ?? "No customer linked";
  return (
    <header ref={setHeader} className="@container grid min-w-0 gap-2">
      <SlimBar header={header} name={name} customerId={customer && can("care") && warnings ? customer.id : null} />
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-40 items-start gap-3 sm:basis-56">
          <span aria-hidden className="hidden size-12 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold sm:grid">{customer ? initials(customer.name) : "?"}</span>
          <div className="grid min-w-0 gap-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="min-w-0 text-xl font-semibold break-words">{name}</h1>
              {visit && !away && (!visit.today || closed || visit.status === "completed") ? <StatusBadge {...visitBadge(visit)} /> : null}
            </div>
            <p className="text-sm text-muted-foreground">
              {!visit ? can("care") ? "No visits yet" : "No visit today"
                : away ? `Last visit ${day(visit.date)}` : [[visit.what, visit.minutes && `${visit.minutes} min`].filter(Boolean).join(", "), [when, visit.place, visit.withName].filter(Boolean).join(", ")].filter(Boolean).join(". ")}
            </p>
            {customer?.notes ? <ProfileNotes key={customer.id} text={customer.notes} /> : null}
            {visit && !away && visit.bookingNote ? <ProfileNotes key={visit.key} from="From the booking: " text={visit.bookingNote} /> : null}
            {visit && !customer && can("book") ? (
              <LinkCustomer name={visit.bookedName ?? undefined} what={visit.what} className="mt-1"
                visit={{ key: visit.key, appointmentRevision: visit.appointmentRevision, ...(visit.bookingRevision === undefined ? {} : { bookingRevision: visit.bookingRevision }) }} />
            ) : null}
          </div>
        </div>
        {top.length ? (
          <div role="group" aria-label={dock ? "Call and book" : "Quick actions"} className={cn("flex justify-end gap-1", dock ? "-mr-3 shrink-0" : "flex-wrap max-sm:-ml-3 max-sm:w-full max-sm:justify-start")}>
            {top.map(({ key, label, short, icon: Icon, brief, run }) => (
              <Button key={key} type="button" variant="ghost" className={cn("min-h-11 min-w-11", brief && BRIEF)} data-quick="" data-key={key} aria-label={label} title={label} aria-keyshortcuts={brief ? undefined : key} onClick={run}>
                <Icon aria-hidden className="size-4" /><span className={cn(brief && "@max-4xl:sr-only")}>{short}</span>
              </Button>
            ))}
          </div>
        ) : null}
        {dock && below.length ? createPortal(
          <div role="group" aria-label="Quick actions" className="flex flex-wrap gap-1">
            {below.map(({ key, label, short, icon: Icon, run }) => (
              <Button key={key} type="button" variant="ghost" className="h-auto min-h-11 min-w-12 flex-col gap-0.5 px-1 py-1 text-xs" data-quick="" data-key={key} aria-label={label} onClick={run}>
                <Icon aria-hidden className="size-5" /><span>{short}</span>
              </Button>
            ))}
          </div>, dock) : null}
      </div>
      {customer && (can("care") || can("note")) ? <Warnings customerId={customer.id} count={warnings} care={can("care")} onOpen={() => setPanel({ kind: "warnings" })} /> : null}
      <Suspense fallback={null}>
        {!customer || !panel ? null
          : panel.kind === "book" ? <VISIT_PARTS.BookNextPanel visit={visit} customerId={customer.id} onClose={close} />
          : panel.kind === "warnings" ? <VISIT_PARTS.WarningsPanel customerId={customer.id} permissions={permissions} onClose={close} />
          : panel.kind === "contact" ? <VISIT_PARTS.ContactPanel customerId={customer.id} onClose={close} />
          : panel.kind === "camera" && visit ? <CameraPanel customerId={customer.id} earlier={[]} area={visit.activityKey} visit={visit} onClose={close} />
          : null}
        {sheet && panel && visit ? (
          <Sheet open onOpenChange={(open) => { if (!open) void leave(); }}>
            <SheetContent side="right" className="w-full max-w-xl" header={<SheetHeader><SheetTitle>{panel.kind === "forms" ? "Fill in a form" : panel.kind === "note" ? "Note" : "Form"}</SheetTitle></SheetHeader>}>
              <InlineErrorBoundary message={panel.kind === "note" ? "Couldn't open the note." : "Couldn't open the form."}>
                <UnsavedScope value={typed}><Suspense fallback={<SkeletonRows label="Loading" rows={4} />}>
                  {panel.kind === "forms" ? <FormChoice activityKey={visit.activityKey} permissions={permissions} onPick={(formKey) => setPanel({ kind: "form", formKey })} />
                    : panel.kind === "note" ? <NoteSheet visit={visit} customerId={customer?.id ?? null} permissions={permissions} onDone={close} />
                    : panel.kind === "form" ? (
                      <div className="grid gap-3">
                        <HandOverButton visit={visit.key} formKey={panel.formKey} customerId={visit.customerId} />
                        <VISIT_PARTS.FormFill visitKey={visit.key} booking={visit.booking} visitRevision={visit.revision} formKey={panel.formKey} permissions={permissions} onDone={close} onCancel={close} />
                      </div>
                    ) : null}
                </Suspense></UnsavedScope>
              </InlineErrorBoundary>
            </SheetContent>
          </Sheet>
        ) : null}
      </Suspense>
    </header>
  );
}

/**
 * On a phone, once the header has scrolled away: whose page it is and the warnings stay on top. It repeats the
 * header for the eye only, so screen readers skip it.
 */
function SlimBar({ header, name, customerId }: { header: HTMLElement | null; name: string; customerId: Id<"customers"> | null }) {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!header || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(([entry]) => setAway(!entry.isIntersecting && entry.boundingClientRect.bottom <= 0));
    watch.observe(header);
    return () => watch.disconnect();
  }, [header]);
  // What is scrolled to, for a focus or an error, stops below the bar.
  const room = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const root = document.documentElement;
    root.style.scrollPaddingTop = `${node.offsetHeight}px`;
    return () => { root.style.scrollPaddingTop = ""; };
  }, []);
  if (!away) return null;
  return createPortal(
    <div ref={room} aria-hidden data-slim-header="" className="fixed inset-x-0 top-0 z-30 grid gap-0.5 border-b border-border bg-background px-4 pt-[calc(var(--admin-top)+0.5rem)] pb-2 md:hidden">
      <p className="line-clamp-1 text-sm font-semibold [overflow-wrap:anywhere]">{name}</p>
      {customerId ? <InlineErrorBoundary message="Couldn't show the warnings." resetKey={customerId}><SlimWarnings customerId={customerId} /></InlineErrorBoundary> : null}
    </div>, document.body);
}

function SlimWarnings({ customerId }: { customerId: Id<"customers"> }) {
  const list = useAboutToday(api.visits.warnings.list, { customerId, today: true });
  if (!list?.warnings.length) return null;
  return <p className="line-clamp-2 text-xs font-medium text-red-800 [overflow-wrap:anywhere] dark:text-red-200">{list.warnings.map((warning) => warning.text).join(" · ")}</p>;
}

/** The note of a visit that has no note step to open, or whose note is already saved. */
function NoteSheet({ visit, customerId, permissions, onDone }: { visit: VisitData; customerId: Id<"customers"> | null; permissions: readonly CustomerPermission[]; onDone: () => void }) {
  const step = visit.steps.find((item) => item.kind === "note")
    ?? { id: "note", label: "Note", button: "Save note", kind: "note" as const, need: "note" as const, formKey: null, state: "open" as const, by: null, at: null, mine: true };
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const frame = useMemo(() => ({ bar, aside: bar, notify: () => {} }), [bar]);
  return (
    <StepFrameContext.Provider value={frame}>
      <NoteStep visit={visit} customerId={customerId} permissions={permissions} step={step} onDone={onDone} onCancel={onDone} />
      <div ref={setBar} className="sticky bottom-0 flex min-w-0 flex-wrap items-center justify-end gap-3 bg-background py-3" />
    </StepFrameContext.Provider>
  );
}

/** A note about the guest, from their profile or this booking: one line, the rest behind "more". Only what this person may read is sent. */
function ProfileNotes({ from, text }: { from?: string; text: string }) {
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  // Asked again whenever the line's width changes: it is narrower for a moment while the header settles.
  const measure = useCallback((node: HTMLParagraphElement | null) => {
    if (!node || all || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setLong(node.scrollHeight > node.clientHeight + 1));
    watch.observe(node);
    return () => watch.disconnect();
  }, [all]);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2">
      <p ref={measure} className={cn("min-w-0 flex-1 basis-0 text-sm font-medium whitespace-pre-wrap [overflow-wrap:anywhere]", !all && "line-clamp-1")}>{from ? <span className="font-normal text-muted-foreground">{from}</span> : null}{text}</p>
      {long ? <Button type="button" variant="link" className="h-auto min-h-11 min-w-11 p-0 pointer-coarse:min-h-11 pointer-coarse:min-w-11" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "less" : "more"}</Button> : null}
    </div>
  );
}

/** The warnings in effect, by their words for someone who may read them. */
function Warnings({ customerId, count, care, onOpen }: { customerId: Id<"customers">; count: number | null; care: boolean; onOpen: () => void }) {
  if (!care) return <Button type="button" variant="ghost" size="sm" className="min-h-11 justify-self-start" onClick={onOpen}>Add a warning</Button>;
  if (!count) return null;
  return (
    <InlineErrorBoundary message={`Couldn't show the ${count === 1 ? "warning" : "warnings"}.`} resetKey={customerId}>
      <WarningChips customerId={customerId} count={count} onOpen={onOpen} />
    </InlineErrorBoundary>
  );
}

function WarningChips({ customerId, count, onOpen }: { customerId: Id<"customers">; count: number; onOpen: () => void }) {
  // The same rule as the count, on the server: in effect today, strictest first.
  const list = useAboutToday(api.visits.warnings.list, { customerId, today: true });
  return (
    <button type="button" aria-label={count === 1 ? "1 warning" : `${count} warnings`} onClick={onOpen} className="flex min-h-11 min-w-0 flex-wrap items-center gap-2 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {(list?.warnings ?? []).slice(0, 3).map((warning) => (
        <span key={warning.id} className="inline-flex min-w-0 items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-800 dark:border-red-400/30 dark:bg-red-400/15 dark:text-red-200">
          <TriangleAlert aria-hidden className="size-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{warning.text}</span>
        </span>
      ))}
      {count > 3 || !list ? <span className="text-sm font-medium">{list ? `and ${count - 3} more` : count === 1 ? "1 warning" : `${count} warnings`}</span> : null}
    </button>
  );
}

/** The forms of this kind of visit that this person may fill in. */
function FormChoice({ activityKey, permissions, onPick }: { activityKey: string; permissions: readonly CustomerPermission[]; onPick: (formKey: string) => void }) {
  const forms = useQuery(api.visits.forms.list, {});
  if (!forms) return <SkeletonRows label="Loading forms" rows={3} />;
  const mine = forms.filter((form) => !form.archived && form.activityKeys.includes(activityKey) && permissions.includes(form.need)).sort((a, b) => a.order - b.order);
  if (!mine.length) return <p className="text-sm text-muted-foreground">No forms for this visit that you can fill in.</p>;
  return (
    <ul className="min-w-0 divide-y divide-border">
      {mine.map((form) => (
        <li key={form.key}><button type="button" onClick={() => onPick(form.key)} className="flex min-h-11 w-full min-w-0 items-center rounded-md text-left text-sm font-medium [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{form.name}</button></li>
      ))}
    </ul>
  );
}
