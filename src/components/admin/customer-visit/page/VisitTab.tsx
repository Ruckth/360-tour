import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { visitClosed } from "convex/shared/visitSteps";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DISCARD_CHANGES, UnsavedScope } from "@/hooks/use-unsaved-guard";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Toast, useToast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { useRouter } from "@/platform/navigation";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffTime } from "@/shared/format/dates";
import { StartContext, StepFrameContext, useStartState, useStepFrame } from "../steps/frame";
import type { VisitData } from "../types";
import { lazyPart } from "../load/lazy-part";
import FinishVisit from "../steps/FinishVisit";
import NotDone from "../steps/NotDone";
import ReadLate from "../steps/ReadWarnings";
import { setHandOverFailed, useHandOverFailed } from "../steps/hand-over/lock";
import ConsentNotice, { aboutHealth, noticeAllowed } from "../health/ConsentNotice";
import { CompareHost } from "../views/CompareHost";
import UntilLoaded from "./UntilLoaded";
import { VisitCardSlot } from "./cards";
import NextCustomer from "./NextCustomer";
import NoVisitToday from "./NoVisitToday";
import PastForms from "./PastForms";
import Stepper from "./Stepper";
import VisitRecord from "./VisitRecord";
import { VISIT_PARTS } from "./parts";
import { useAboveBars } from "./use-above-bars";
import { useBlankColumns } from "./use-blank-columns";
import { useDockRoom } from "./use-dock-room";
import { useShortcuts, useUndoKey } from "./use-shortcuts";
import type { PageData } from "./use-page-data";
import { day } from "./visit-status";
import { customerVisitPath, visitTabsFor } from "./visit-links";

const RunWarning = lazyPart(() => import("../massage/RunWarning"));

/** Without one of these, no form opens and no earlier answer is shown. */
const PAST_FORMS: readonly CustomerPermission[] = ["forms", "healthAdd", "care", "treat"];
/** The first part of a column needs no line over it: in one column only the page's first, beside each other both. */
const FIRST = { main: "[&>:first-child>section]:border-t-0", side: "", beside: "@3xl:[&>:first-child>section]:border-t-0 @3xl:[&>section:first-child]:border-t-0" } as const;
/** By the room the cards have, not the screen's width: today's list beside the page takes some of it. */
const LAYOUTS = { wide: "@3xl:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]", even: "@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]", one: "" } as const;

type Picked = { visit: string; step: string } | null;
/** Where a step's buttons go; `setSlot` is absent on a phone, whose dock has its own place. */
type Slots = { setSlot?: (node: HTMLDivElement | null) => void; setAside: (node: HTMLDivElement | null) => void };

/** The Visit tab, under the page's header. `customerId` null on a visit without a linked customer. */
export default function VisitTab({ customerId, visit: visitKey, permissions, page, away, picked, onPick, onForm, onDock }: {
  customerId: Id<"customers"> | null; visit?: string; permissions: readonly CustomerPermission[];
  /** visits/visit:open, read by the page for its header too. */
  page: { data: PageData | undefined; moved: boolean; error: Error | undefined };
  /** The address names no visit and the customer has none today. */
  away: boolean;
  /** A step picked by hand, kept by the page so the header's Note can open the note step. */
  picked: Picked; onPick: Dispatch<SetStateAction<Picked>>;
  /** Opens one form over the page. */
  onForm: (formKey: string) => void;
  /** The place in a phone's dock for the header's Photo, Form and Note; null when there is no dock. */
  onDock: (node: HTMLDivElement | null) => void;
}) {
  const { data, moved, error } = page;
  const toast = useToast();
  const router = useRouter();
  const phone = useIsMobile();
  const [bar, setSlot] = useState<HTMLDivElement | null>(null);
  const [aside, setAside] = useState<HTMLDivElement | null>(null);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const frame = useMemo(() => ({ bar, aside, notify: toast.show }), [bar, aside, toast.show]);
  useDockRoom(dock);
  const quickAt = useCallback((node: HTMLDivElement | null) => { setDock(node); onDock(node); }, [onDock]);
  useShortcuts({
    // The main button of the open step is the last one in its bar. A letter only goes to it; Enter does it.
    d: () => bar?.querySelector<HTMLElement>("button:last-of-type:enabled, a:last-of-type")?.focus(),
    ...(customerId ? Object.fromEntries(visitTabsFor(permissions).map((tab, index) => [String(index + 1), () => router.push(customerVisitPath(customerId, { tab: tab.id, visit: visitKey }))])) : {}),
  });
  useUndoKey(toast.current?.action ? toast.run : undefined);
  const above = useAboveBars(!!toast.current);
  // A visit opened by its own address gets the customer's page, with its tabs, once someone is linked.
  const linked = customerId ? null : data?.visit?.customerId;
  useEffect(() => {
    if (linked) router.replace(customerVisitPath(linked, { visit: visitKey }), { onlyWhileOn: window.location.pathname });
  }, [linked, visitKey, router]);
  // The health notice stands above the steps, so it is asked for beside the visit and drawn with it: coming
  // in later it would push the steps down under a finger. A read that fails holds nothing back.
  const asksFor = data?.customer?.id ?? customerId;
  const health = useQueryStatus(api.visits.health.status, asksFor && noticeAllowed(permissions) ? { customerId: asksFor } : "skip");
  const awaited = !!data?.visit && !!asksFor && noticeAllowed(permissions) && aboutHealth(data.visit) && health.data === undefined && !health.error;
  // To the page's error boundary for this tab; the header and the other tabs stay.
  if (error) throw error;
  if (!data || awaited) return <SkeletonRows label="Loading visit" rows={5} />;
  return (
    <StepFrameContext.Provider value={frame}>
      <div className="mx-auto grid w-full min-w-0 max-w-6xl content-start gap-3 px-4 pb-4 sm:px-6 max-md:pb-[calc(var(--visit-dock,0px)+1rem)]">
        {moved ? <p role="status" className="rounded-lg bg-muted p-3 text-sm font-medium">That visit now belongs to someone else. What you had chosen there wasn’t saved.</p> : null}
        {/* Another visit or another person: nothing chosen, typed or left open for one is carried to the next. */}
        {data.visit ? <Visit key={`${data.visit.key}:${data.visit.customerId ?? ""}`} data={data} visit={data.visit} permissions={permissions} slots={{ setSlot: phone ? undefined : setSlot, setAside }} picked={picked} onPick={onPick} onForm={onForm} away={away} />
          : <p className="text-sm text-muted-foreground">No booking today.</p>}
      </div>
      {/* A phone's dock: the step's main button above the tab bar, and the header's Photo, Form and Note. */}
      {phone && data.visit?.today ? (
        <StickyActionBar position="fixed" data-admin-bottom-bar="sm" data-visit-dock="" className="items-stretch gap-2 px-3 pt-2 pb-2 [&:not(:has(button,a,[role=alert]))]:hidden">
          <div ref={quickAt} data-dock-quick="" className="flex max-w-full gap-1 empty:hidden" />
          <div ref={setSlot} data-bar="" className="flex min-w-[7.5rem] flex-1 flex-wrap items-center justify-end gap-2 [&>a]:min-h-11 [&>a]:flex-1 [&>button]:min-h-11 [&>button]:flex-1" />
        </StickyActionBar>
      ) : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} style={above} />
    </StepFrameContext.Provider>
  );
}

function Visit({ data, visit, permissions, slots, picked, onPick: setPicked, onForm, away }: {
  data: PageData; visit: VisitData; permissions: readonly CustomerPermission[]; slots: Slots;
  picked: Picked; onPick: Dispatch<SetStateAction<Picked>>; onForm: (formKey: string) => void; away: boolean;
}) {
  const { customer, visits } = data;
  /** A step picked by hand, on this visit only. */
  const step = picked?.visit === visit.key ? picked.step : null;
  const shown = step ?? visit.currentStepId;
  const customerId = customer?.id ?? null;
  const start = useStartState();
  const handOverFailed = useHandOverFailed(visit.key);
  return (
    <StartContext.Provider value={start}>
      <ReadLate visit={visit} permissions={permissions} />
      {away ? null : <Notes visit={visit} onForm={customer && permissions.includes("forms") ? (formKey) => {
        // A form that has a step of its own is filled in there.
        const own = visit.steps.find((item) => item.formKey === formKey && item.mine);
        if (own) setPicked({ visit: visit.key, step: own.id });
        else onForm(formKey);
      } : undefined} />}
      {handOverFailed ? (
        <div role="alert" className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive p-3 text-sm font-medium">
          <p className="min-w-0">The form the customer filled in couldn’t be saved. Ask them again.</p>
          <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => setHandOverFailed(null)}>Dismiss</Button>
        </div>
      ) : null}
      {start.left && visit.status !== "in_service" && !visitClosed(visit.status)
        ? <p role="alert" className="rounded-lg border border-destructive p-3 text-sm font-medium">{start.left}</p> : null}
      {customer && visits.length > 1 ? (
        <SegmentedTabs as="nav" variant="pill" label="Visits" value={visit.key} className="max-w-full"
          tabs={visits.map((item) => ({
            value: item.key, href: customerVisitPath(customer.id, { visit: item.key }),
            label: `${item.activityName} ${item.today && item.start !== null ? staffTime(item.start) : item.today ? "today" : day(item.date)}`,
          }))} />
      ) : null}
      <ConsentNotice visit={visit} customerId={customerId} permissions={permissions} />
      {visit.today ? (
        <>
          <Steps key={visit.key} visit={visit} customerId={customerId} permissions={permissions} shown={shown} onPick={(id) => setPicked(id ? { visit: visit.key, step: id } : null)}
            onLeave={(id) => setPicked((now) => now?.visit === visit.key && now.step === id ? null : now)} slots={slots} />
          <UntilLoaded><Cards visit={visit} customerId={customerId} permissions={permissions} shown={shown} /></UntilLoaded>
        </>
      ) : away && customerId ? <NoVisitToday visit={visit} customerId={customerId} permissions={permissions} />
        : <VisitRecord visit={visit} customerId={customerId} permissions={permissions} />}
      <CompareHost visit={visit} customerId={customerId} permissions={permissions} />
    </StartContext.Provider>
  );
}

/** What stands in the way before a start, and what was already missed. */
function Notes({ visit, onForm }: { visit: VisitData; onForm?: (formKey: string) => void }) {
  // The start step says these itself, with what to do about them.
  const atStart = visit.steps.find((step) => step.id === visit.currentStepId)?.kind === "run";
  const without = (
    <>
      {visit.startedWithout ? <p className="text-sm">{`${visit.startedWithout.by} started without ${visit.startedWithout.missing.join(", ") || `${visit.startedWithout.count} form(s)`}`}</p> : null}
      {visit.startedWith ? <p className="text-sm">{`${visit.startedWith.by} started after reading the new warning`}</p> : null}
      {visit.readLate ? <p className="text-sm">{`${visit.readLate.by} read the new warning while it ran, ${staffTime(visit.readLate.at)}`}</p> : null}
    </>
  );
  // A record of another day has nothing left to warn about.
  if (!visit.today) return without;
  return (
    <>
      {visit.held ? <p className="text-sm font-medium">Ask the doctor before treatment.</p> : null}
      {visit.unlinked && !atStart ? <p className="text-sm">No customer is linked, so warnings couldn’t be checked.</p> : null}
      {visit.missingCount && !atStart ? <p className="text-sm"><NotDone forms={visit.missing} count={visit.missingCount} onOpen={onForm} /></p> : null}
      {without}
    </>
  );
}

type PartProps = { visit: VisitData; customerId: Id<"customers"> | null; permissions: readonly CustomerPermission[] };

/** Nothing this person can still do here. A cancelled visit says so in its step instead. */
const nothingLeft = (visit: VisitData) => !visitClosed(visit.status)
  && !visit.steps.some((step) => step.mine && (step.state === "open" || step.state === "running"));

/**
 * The open step. A step left for another one stays drawn, out of sight, so what was typed or signed is
 * still there on the way back. That is in the page only: nothing of it is written to the device.
 */
function Steps({ visit, customerId, permissions, shown, onPick, onLeave, slots }: PartProps & {
  shown: string | null; onPick: (id: string | null) => void; slots: Slots;
  /** This step is done with. One that was opened since stays open: a save can answer late. */
  onLeave: (id: string) => void;
}) {
  const running = visit.steps.find((step) => step.kind === "run" && step.state === "running");
  const [kept, setKept] = useState<string[]>([]);
  if (shown && !kept.includes(shown)) setKept([...kept, shown]);
  const frame = useStepFrame();
  const { setAside: asideAt, setSlot: barAt } = slots;
  const away = useMemo(() => ({ ...frame, bar: null, aside: null }), [frame]);
  const open = useRef<HTMLDivElement>(null);
  const state = `${shown}:${visit.steps.find((step) => step.id === shown)?.state}`;
  const before = useRef(state);
  // The step or its state changed under the keyboard: it goes to the title of the step that is there now.
  useEffect(() => {
    if (before.current === state) return;
    before.current = state;
    const at = document.activeElement;
    if (at === document.body || frame.bar?.contains(at)) open.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }, [state, frame.bar]);
  const close = (id: string) => { setKept((ids) => ids.filter((item) => item !== id)); onLeave(id); };
  return (
    <div className="grid min-w-0 gap-3">
      {running && running.id !== shown ? <Suspense fallback={null}><RunWarning visit={visit} /></Suspense> : null}
      {nothingLeft(visit) ? <NextCustomer visit={visit} /> : null}
      {/* One card: the steps, the one that is open, and its buttons at its foot. */}
      <div data-step-card="" className="min-w-0 rounded-xl border border-border bg-card">
        <div className="border-b border-border px-3 py-1 sm:px-4 sm:py-2">
          <Stepper steps={visit.steps} currentId={visit.currentStepId} shownId={shown} onPick={onPick} />
        </div>
        <FinishVisit visit={visit} permissions={permissions} />
        {visit.inPage ? kept.map((id) => (
          <div key={id} ref={id === shown ? open : undefined} hidden={id !== shown} className="min-w-0 motion-safe:animate-[toast-in_200ms_cubic-bezier(0.23,1,0.32,1)]">
            <StepFrameContext.Provider value={id === shown ? frame : away}>
              <Suspense fallback={<SkeletonRows label="Loading step" rows={2} />}>
                <VISIT_PARTS.StepPanel visit={visit} customerId={customerId} permissions={permissions} stepId={id} onClose={() => close(id)} />
              </Suspense>
            </StepFrameContext.Provider>
          </div>
        )) : <StepInPanel visit={visit} customerId={customerId} permissions={permissions} shown={shown} onLeave={onLeave} />}
        {/* Stays in sight only while its card is, and only when it holds the step's main button. */}
        <div data-step-foot="" className="flex min-w-0 flex-wrap items-center gap-2 rounded-b-xl border-t border-border bg-card px-4 py-3 [&:not(:has(button,a,[role=alert]))]:hidden md:has-[[data-bar]>*]:sticky md:has-[[data-bar]>*]:bottom-0 md:has-[[data-bar]>*]:z-10">
          <div ref={asideAt} className="-ml-4 flex flex-wrap items-center gap-2 empty:hidden [&>a]:min-h-11 [&>button]:min-h-11" />
          {barAt ? <div ref={barAt} data-bar="" className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden [&>a]:min-h-11 [&>button]:min-h-11" /> : null}
        </div>
      </div>
    </div>
  );
}

/** "Fill in the step on the page" off: the page names the step, and it is done in a side panel. */
function StepInPanel({ visit, customerId, permissions, shown, onLeave }: PartProps & { shown: string | null; onLeave: (id: string) => void }) {
  const frame = useStepFrame();
  /** The step the panel was opened on: it stays there while the visit moves on. */
  const [opened, setOpened] = useState<string | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const inside = useMemo(() => ({ ...frame, bar, aside: bar }), [frame, bar]);
  const confirm = useConfirm();
  const step = visit.steps.find((item) => item.id === shown);
  const [typed] = useState(() => new Set<object>());
  const leave = async () => { if (!typed.size || await confirm(DISCARD_CHANGES)) setOpened(null); };
  return (
    <>
      {step && frame.bar ? createPortal(<Button type="button" className="min-h-11" onClick={() => setOpened(step.id)}>{`Open ${step.label.toLowerCase()}`}</Button>, frame.bar) : null}
      {opened ? (
        <Sheet open onOpenChange={(next) => { if (!next) void leave(); }}>
          <SheetContent side="right" className="w-full max-w-xl" header={<SheetHeader><SheetTitle>{visit.steps.find((item) => item.id === opened)?.label ?? "Step"}</SheetTitle></SheetHeader>}>
            <StepFrameContext.Provider value={inside}>
              <UnsavedScope value={typed}>
                <Suspense fallback={<SkeletonRows label="Loading step" rows={2} />}>
                  <VISIT_PARTS.StepPanel visit={visit} customerId={customerId} permissions={permissions} stepId={opened} onClose={() => { setOpened((now) => now === opened ? null : now); onLeave(opened); }} />
                </Suspense>
              </UnsavedScope>
              <div ref={setBar} className="sticky bottom-0 flex min-w-0 flex-wrap items-center justify-end gap-3 bg-background py-3 empty:hidden [&>a]:min-h-11 [&>button]:min-h-11" />
            </StepFrameContext.Provider>
          </SheetContent>
        </Sheet>
      ) : null}
    </>
  );
}

function Cards({ visit, customerId, permissions, shown }: PartProps & { shown: string | null }) {
  const column = (name: "main" | "side") => visit.cards.filter((card) => visit.layout === "one" ? name === "main" : card.column === name);
  const history = (name: "main" | "side") => !!customerId && name === (visit.layout === "one" ? "main" : "side") && PAST_FORMS.some((permission) => permissions.includes(permission));
  const filled = (["main", "side"] as const).filter((name) => column(name).length || history(name));
  const grid = useBlankColumns();
  return (
    // A column with nothing in it for this person leaves no hole: the other takes the width.
    <div className="@container min-w-0">
      <div ref={grid} className={cn("grid min-w-0 items-start gap-4 has-[>[data-blank]]:grid-cols-1", filled.length > 1 && LAYOUTS[visit.layout])}>
        {filled.map((name) => (
          <div key={name} data-column={name} className={cn("grid min-w-0 content-start gap-4 data-blank:hidden", FIRST[name], name === "side" && filled.length > 1 && FIRST.beside)}>
            {column(name).map((card) => <VisitCardSlot key={card.id} card={card} visit={visit} customerId={customerId} permissions={permissions} shownStepId={shown} />)}
            {history(name) ? <PastForms customerId={customerId!} permissions={permissions} /> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
