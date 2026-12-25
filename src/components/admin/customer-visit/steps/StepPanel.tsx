import { api } from "convex/_generated/api";
import { CUSTOMER_PERMISSION_GROUPS } from "@/components/admin/customer-visit/permission-labels";
import { HEALTH_CARD_FORMS } from "convex/shared/visitAnswers";
import { isOwnStep, visitClosed } from "convex/shared/visitSteps";
import { useMutation } from "convex/react";
import { Camera } from "lucide-react";
import { Suspense, useEffect, useState, type ComponentType } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { staffTime } from "@/shared/format/dates";
import { CameraPanel } from "../files/pieces/LazyCamera";
import type { StepBodyProps, StepPanelProps, VisitData } from "../types";
import { changeOf, InStepContext, statusChangeOf, useStepFrame, useVisitAction } from "./frame";
import HandOverButton from "./hand-over/HandOverButton";
import PayStep from "./PayStep";
import StepActions from "./StepActions";
import { lazyPart } from "../load/lazy-part";

// Its own lazyPart(): importing page/parts.tsx here would make an import cycle.
const BodyStep = lazyPart(() => import("../massage/BodyStep"));
const RunTimer = lazyPart(() => import("../massage/RunTimer"));
const NoteStep = lazyPart(() => import("../massage/NoteStep"));
const RegisterStep = lazyPart(() => import("../stay/RegisterStep"));
const KeyStep = lazyPart(() => import("../stay/KeyStep"));
const FormFill = lazyPart(() => import("../forms/FormFill"));
const HealthEntry = lazyPart(() => import("../health/HealthEntry"));
const StartStep = lazyPart(() => import("./StartStep"));

type Step = VisitData["steps"][number];
const BODIES: Partial<Record<Step["kind"], ComponentType<StepBodyProps>>> = {
  body: BodyStep, note: NoteStep, register: RegisterStep, key: KeyStep,
};
const HEALTH_KINDS: Record<string, "vitals" | "scan" | "review"> = { vitals: "vitals", bodyscan: "scan", review: "review" };
const SWITCHES = new Map(CUSTOMER_PERMISSION_GROUPS.flatMap((group) => group.permissions.map(({ key, label }) => [key, label] as const)));

/** The health forms draw their own Save: its row stays at the foot of the screen, above a phone's dock. */
const PINNED_SAVE = "min-w-0 [&_form_div:has(>button[type=submit])]:sticky [&_form_div:has(>button[type=submit])]:bottom-[calc(var(--admin-tab-bar,0px)+var(--visit-dock,0px))] md:[&_form_div:has(>button[type=submit])]:bottom-0 [&_form_div:has(>button[type=submit])]:z-10 [&_form_div:has(>button[type=submit])]:bg-card [&_form_div:has(>button[type=submit])]:py-2";

const note = (text: string) => <p className="text-sm text-muted-foreground">{text}</p>;

/** "Start massage" ends as "Finish massage". */
const finishLabel = (step: Step) => step.button.startsWith("Start") ? step.button.replace("Start", "Finish") : `Finish ${step.label.toLowerCase()}`;

function Content(props: StepBodyProps) {
  const { step, visit, customerId, permissions, onDone, onCancel } = props;
  if (step.kind === "form" && step.formKey) {
    if (!customerId) return note("Link a customer to this visit first.");
    if (HEALTH_CARD_FORMS.includes(step.formKey)) {
      return (
        <div className={PINNED_SAVE}>
          <HealthEntry kind={HEALTH_KINDS[step.formKey]} customerId={customerId} visit={visit} permissions={permissions} onDone={onDone} onCancel={onCancel} />
        </div>
      );
    }
    return (
      <>
        <HandOverButton visit={visit.key} formKey={step.formKey} customerId={customerId} />
        <FormFill visitKey={visit.key} booking={visit.booking} visitRevision={visit.revision} formKey={step.formKey} permissions={permissions} onDone={onDone} onCancel={onCancel} />
      </>
    );
  }
  const Part = BODIES[step.kind];
  return Part ? <Part {...props} /> : null;
}

/** Arrived, running and finished: read from the appointment, so they change its status. */
function StatusStep(props: StepBodyProps) {
  const { step, visit, onDone } = props;
  const arrive = useMutation(api.visits.visit.arrive);
  const finish = useMutation(api.visits.visit.finish);
  const { notify } = useStepFrame();
  const { busy, error, run } = useVisitAction();
  const running = step.state === "running";
  // A double tap on Start must not finish what it just started.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setSettled(true), 1000);
    return () => clearTimeout(timer);
  }, [running]);

  async function press() {
    const saved = await run(running ? "finish" : "arrive", (operationKey) => (running ? finish : arrive)(statusChangeOf(visit, operationKey)));
    if (!saved) return;
    notify(running ? `${step.label} finished.` : "Marked arrived.");
    onDone();
  }

  return (
    <>
      {running ? <Suspense fallback={<SkeletonRows label="Loading the timer" rows={2} />}><RunTimer {...props} /></Suspense>
        : <p className="text-sm text-muted-foreground">Mark them arrived when they are here.</p>}
      <StepActions error={error}>
        <Button type="button" disabled={busy || running && !settled} onClick={() => void press()}>{running ? finishLabel(step) : step.button}</Button>
      </StepActions>
    </>
  );
}

/** Tick and photo steps: nothing to save but that they are done. */
function TickStep({ step, visit, customerId, permissions, onDone }: StepBodyProps) {
  const complete = useMutation(api.visits.visit.completeStep);
  const undo = useMutation(api.visits.visit.undoStep);
  const { notify } = useStepFrame();
  const { busy, error, run } = useVisitAction();
  const [camera, setCamera] = useState(false);
  const photo = step.kind === "photo";

  async function press() {
    const saved = await run(`done ${step.id}`, (operationKey) => complete({ ...changeOf(visit, operationKey), stepId: step.id }));
    if (!saved) return;
    notify(`${step.label} done.`, { label: "Undo", run: () => undo({ ...changeOf(visit, crypto.randomUUID(), saved.revision), stepId: step.id }) });
    onDone();
  }

  return (
    <>
      {photo && customerId && permissions.includes("photoAdd") ? (
        <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => setCamera(true)}><Camera aria-hidden className="size-4" />Take photos</Button>
      ) : null}
      {camera && customerId ? <CameraPanel customerId={customerId} earlier={[]} area={visit.activityKey} visit={visit} onClose={() => setCamera(false)} /> : null}
      <StepActions error={error}>
        <Button type="button" disabled={busy} onClick={() => void press()}>{photo ? "Done" : step.button}</Button>
      </StepActions>
    </>
  );
}

function Who({ step }: { step: Step }) {
  const word = step.state === "skipped" ? "Skipped" : "Done";
  return <p role="status" className="text-sm text-muted-foreground">{step.by && step.at !== null ? `${word} by ${step.by}, ${staffTime(step.at)}.` : `${word}.`}</p>;
}

/** A step that is behind: who did it, and for the page's own steps a way to open it again. */
function Behind(props: StepBodyProps) {
  const { step } = props;
  const [again, setAgain] = useState(false);
  return (
    <>
      <Who step={step} />
      {step.state === "done" && isOwnStep(step) && step.mine && step.kind !== "tick" && step.kind !== "photo" ? (
        again ? <Content {...props} onCancel={() => setAgain(false)} />
          : <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => setAgain(true)}>Change</Button>
      ) : null}
    </>
  );
}

/** A note written ahead of its turn is read where it was written: the page doesn't go back to the current step. */
const stay = () => {};

/** Steps whose body holds typing that a colleague's save must not wipe. */
const TYPED: readonly Step["kind"][] = ["form", "body", "note", "register"];

function Body(props: StepBodyProps) {
  const { step, visit } = props;
  const behind = step.state === "done" || step.state === "skipped";
  const [openedToFill] = useState(!behind && step.mine && TYPED.includes(step.kind));
  if (visitClosed(visit.status)) return note("This booking was cancelled or marked as a no-show, so nothing can be added to it.");
  // The body stays the same element when its step is done, so what it is still saving isn't lost.
  if (openedToFill) return <>{behind ? <Who step={step} /> : null}<Content {...props} /></>;
  if (behind) return <Behind {...props} />;
  if (!step.mine) return note(step.waiting ? `Waiting for ${step.waiting}.` : `Someone else does this. It needs “${SWITCHES.get(step.need)}”.`);
  if (step.kind === "arrive" || step.kind === "run" && step.state === "running") return <StatusStep {...props} />;
  if (step.kind === "run") return <StartStep {...props} />;
  if (step.kind === "pay") return <PayStep {...props} />;
  if (step.kind === "tick" || step.kind === "photo") return <TickStep {...props} />;
  return <Content {...props} />;
}

/** The frame of one step, with the body for its kind. Part G1 owns it. */
export default function StepPanel({ stepId, visit, customerId, permissions, onClose }: StepPanelProps) {
  const skip = useMutation(api.visits.visit.skipStep);
  const undo = useMutation(api.visits.visit.undoStep);
  const { notify } = useStepFrame();
  const { busy, error, run } = useVisitAction();
  const index = visit.steps.findIndex((item) => item.id === stepId);
  const step = visit.steps[index];
  if (!step) return null;
  const own = isOwnStep(step) && step.mine && !visitClosed(visit.status);

  async function change(skipped: boolean) {
    const saved = await run(`${skipped ? "skip" : "undo"} ${stepId}`, (operationKey) => (skipped ? skip : undo)({ ...changeOf(visit, operationKey), stepId }));
    if (!saved) return;
    if (!skipped) return;
    notify(`Skipped ${step.label}.`, { label: "Undo", run: () => undo({ ...changeOf(visit, crypto.randomUUID(), saved.revision), stepId }) });
    onClose();
  }

  return (
    <section aria-label={step.label} className="grid min-w-0 gap-3 p-4">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <h2 tabIndex={-1} className="rounded-sm text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{step.label}</h2>
        <p className="text-xs text-muted-foreground">{`${index + 1} of ${visit.steps.length}`}</p>
      </div>
      <StepActions secondary={own && (step.state === "open" || step.state === "missed") ? (
        <Button type="button" variant="ghost" className="order-first" disabled={busy} onClick={() => void change(true)}>Skip</Button>
      ) : own && (step.state === "done" || step.state === "skipped") ? (
        <Button type="button" variant="ghost" className="order-first" disabled={busy} onClick={() => void change(false)}>Undo</Button>
      ) : null} />
      <p role="alert" className="text-sm text-destructive empty:hidden">{error}</p>
      <InlineErrorBoundary message={`Couldn't show ${step.label}.`} resetKey={`${visit.key}:${step.id}`}>
        <Suspense fallback={<SkeletonRows label={`Loading ${step.label}`} rows={2} />}>
          <InStepContext.Provider value>
            <Body key={`${visit.key}:${step.id}`} visit={visit} customerId={customerId} permissions={permissions} step={step} onDone={step.kind === "note" && visit.currentStepId !== step.id ? stay : onClose} onCancel={onClose} />
          </InStepContext.Provider>
        </Suspense>
      </InlineErrorBoundary>
    </section>
  );
}
