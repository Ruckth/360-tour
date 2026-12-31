import { api } from "convex/_generated/api";
import { typedOver, type IntakeAnswers } from "convex/shared/intakeRules";
import { tooFirm } from "convex/shared/massagePressure";
import { DISCUSS_ON_ARRIVAL } from "convex/shared/visitAnswers";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { Suspense, useRef, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import type { InlineForm, StepBodyProps } from "../types";
import BeforeService from "./BeforeService";
import { statusChangeOf, useStartState, useStepFrame, useVisitAction } from "./frame";
import { NewWarnings } from "./ReadWarnings";
import { choiceFromMap, missingBeforeServiceFields } from "./start-rules";
import { lazyPart } from "../load/lazy-part";
import { useAboutToday } from "../load/use-about-today";

type MapPicks = { pressure: string | null; scent: string | null };

const FormFill = lazyPart(() => import("../forms/FormFill"));

/**
 * Starting from a step: the questions asked on it (safety answers, the booking's own), then the start.
 * What was answered is saved first, also with "Start anyway". A Yes writes a warning, and the start is a
 * second tap after reading it; the server refuses one that hasn't read it.
 */
export default function useStart({ visit, permissions }: Pick<StepBodyProps, "visit" | "permissions">, label: string,
  /** On the body map step: the pressure and scent its pickers show. The tap that starts saves them. */
  picks?: MapPicks | null) {
  const start = useMutation(api.visits.visit.start);
  const { notify } = useStepFrame();
  const { busy, error, run } = useVisitAction();
  const { typed, setTyped, setLeft } = useStartState();
  const [blocked, setBlocked] = useState("");
  /** A start was tapped with questions left open: "Start anyway" is offered from then on. */
  const [short, setShort] = useState(false);
  const form = useRef<InlineForm>(null);
  const sending = useRef(false);
  /** From the tap until the last answer: saving what was asked, what the step saves, and the start. */
  const [going, setGoing] = useState(false);
  const before = visit.beforeService;
  const rules = useAboutToday(api.visits.warnings.rules, visit.customerId && permissions.includes("treat") && before?.fields.some((field) => field.key === "pressure") ? { customerId: visit.customerId } : "skip");
  const gentle = !!rules && (rules.gentle || rules.hold);
  const given = { ...typed?.answers ?? before?.answers };
  // Answered before a doctor's rule began: asked again.
  if (tooFirm(given.pressure, gentle)) delete given.pressure;
  /** Picked in the form on the step: that stands, whatever the map held before. */
  const [inForm, setInForm] = useState("");
  // What was chosen on the body map also answers the booking's question of the same name: it is chosen once.
  const asksMap = before?.fields.filter((field) => (field.key === "pressure" || field.key === "scent") && field.type === "choice") ?? [];
  const saved = useQuery(api.visits.care.current, picks === undefined && asksMap.length ? { visit: visit.key } : "skip")?.map;
  // It is the newest choice there is, until the question itself is answered here; on the map's own step its pickers are the question.
  const answeredHere = (key: string) => typed?.answers[key] !== undefined && typed.answers[key] !== typed.from[key];
  const onMap: IntakeAnswers = Object.fromEntries(asksMap.flatMap((field) => {
    const key = field.key as keyof MapPicks;
    const value = !inForm.includes(key) && (picks || !answeredHere(key)) && choiceFromMap(field.choices, (picks ?? saved)?.[key]);
    return value && !tooFirm(value, gentle) ? [[key, value]] : [];
  }));
  const fromMap = Object.fromEntries(Object.entries(onMap).filter(([key, value]) => value !== given[key]));
  const answers = { ...given, ...fromMap };
  /** `shown`: the answers `next` was made from. What only the map said stays the map's. `back`: put back as the booking has it, so not answered here. */
  const type = (next: IntakeAnswers, shown: IntakeAnswers = answers, back: readonly string[] = []) => {
    if (!before) return;
    const stored = { ...next }, from = { ...typed?.from ?? before.answers };
    for (const { key } of asksMap) {
      if (back.includes(key)) from[key] = next[key];
      else if (next[key] !== shown[key]) delete from[key];
      else if (given[key] === undefined) delete stored[key];
      else stored[key] = given[key];
    }
    setTyped({ revision: typed?.revision ?? before.revision, from, answers: stored });
  };
  const unanswered = before ? missingBeforeServiceFields(before.fields, answers).length : 0;
  useUnsavedGuard(typed !== null);
  // Pressure and scent can be asked by the form on the step and by the booking's own questions: they are
  // then asked once, by the form, and what is picked there is the booking's answer too.
  const prepared = useQuery(api.visits.answers.prepare, visit.ask && visit.customerId && before ? { visit: visit.key, formKey: visit.ask } : "skip");
  const twice = prepared?.canFill ? asksMap.filter((field) => prepared.questions.some((question) => question.key === field.key && question.type === "choice" && question.sensitivity === "plain"
    // A required one is left out only while every choice of the form can answer it.
    && (!field.required || question.choices?.every((choice) => field.choices?.includes(choice))))) : [];
  /** What this step itself put into the booking's answers, to take back when the choice is taken back. */
  const copied = useRef(new Set<string>());
  function copyToBooking(picked: Record<string, string | undefined>) {
    let next = given;
    const back: string[] = [];
    setInForm(twice.map((field) => field.key).filter((key) => picked[key]).join(" "));
    for (const field of twice) {
      const value = picked[field.key];
      // A choice the booking's question doesn't offer stays with the form and the body map.
      if (value !== undefined && field.choices?.includes(value)) {
        if (next[field.key] !== value) { next = { ...next, [field.key]: value }; copied.current.add(field.key); }
      } else if (copied.current.delete(field.key)) {
        next = { ...next };
        if (before?.answers[field.key] === undefined) delete next[field.key];
        else next[field.key] = before.answers[field.key];
        back.push(field.key);
      }
    }
    if (next !== given) type(next, given, back);
  }
  /** A warning this visit's answers wrote: the button says it is read. */
  const reading = visit.newWarnings.length > 0;
  const askBlocks = visit.missing.some((item) => item.key === visit.ask && item.mustAnswer);
  /** The form asked here was left unfinished and already warned: reading that is enough to start. */
  const skipAsk = !askBlocks && visit.newWarnings.some((warning) => warning.formKey === visit.ask);

  /** Before the step saves anything of its own: false marks the open questions and offers "Start anyway". */
  function check() {
    const ok = !visit.ask || skipAsk || (form.current?.ready() ?? false);
    if (!ok) setShort(true);
    return ok;
  }

  /**
   * `anyway`: without what is missing. `between`: what the step saves after the answers and before the start,
   * from the visit's revision then; null = it wasn't saved, so nothing starts. `saveOnly` stops before the
   * start: what was asked and the step's own save are kept, whatever is still open.
   */
  async function go({ anyway = false, saveOnly = false, between }: { anyway?: boolean; saveOnly?: boolean; between?: (revision: number) => Promise<number | null> } = {}) {
    if (sending.current) return;
    sending.current = true;
    setGoing(true);
    try {
      setBlocked("");
      setLeft("");
      // Answered or set aside elsewhere since the typing began: looked at once, with what was typed kept, before anything is saved.
      if (typed && typed.revision !== before?.revision && !saveOnly) {
        // Nothing is left to ask: theirs stand, and the form shows them.
        setTyped(before && { revision: before.revision, from: before.answers, answers: typedOver(typed.from, typed.answers, before.answers) });
        setBlocked("The booking’s answers changed meanwhile. Check them, then start.");
        return;
      }
      let seen = visit.revision;
      let asked = false;
      /** This tap wrote a warning: it is read before anything starts. */
      let warned = false;
      const done: string[] = [];
      if (visit.ask) {
        const inline = form.current;
        asked = inline?.complete() ?? false;
        if (!asked && !anyway && !skipAsk && !saveOnly) { inline?.ready(); setShort(true); return; }
        if (inline) {
          const saved = await inline.save(!asked);
          if (saved === null) return;
          if (saved !== "nothing") {
            seen = saved.visitRevision;
            warned = saved.fresh && saved.warningIds.length > 0;
            done.push("answers");
          }
        }
      }
      if (between) {
        const next = await between(seen);
        if (next === null) {
          if (done.length) setLeft(saveOnly ? "The answers were saved. The body map wasn’t." : `The answers were saved. The body map wasn’t, and ${label.toLowerCase()} didn’t start.`);
          return;
        }
        seen = next;
        done.push("body map");
      }
      if (warned) { notify("Saved. Read the warning, then start."); return; }
      if (saveOnly) return;
      const without = visit.missing.filter((item) => !(asked && item.key === visit.ask));
      let failed: unknown;
      const result = await run("start", (operationKey) => start({
        ...statusChangeOf(visit, operationKey, seen),
        ...(anyway || skipAsk && !asked ? { startWithout: without.map((item) => item.key), startAnyway: visit.missingCount } : {}),
        ...(reading ? { read: visit.newWarnings.map((warning) => warning.answerId) } : {}),
        ...(before && (typed || Object.keys(fromMap).length) ? { beforeService: { expectedRevision: typed?.revision ?? before.revision, answers } } : {}),
      }).catch((failure: unknown) => { failed = failure; throw failure; }));
      const saved = done.length ? `The ${done.join(" and ")} ${done.length > 1 || done[0] === "answers" ? "were" : "was"} saved.` : "";
      if (!result) {
        // A refusal says why. No answer at all: it may have started.
        if (saved && failed) setLeft(failed instanceof ConvexError
          ? `${saved} ${label} didn’t start: ${errorText(failed, "it was refused.")}`
          : `${saved} No reply came for the start: check whether it is running before trying again.`);
        return;
      }
      if (result.kind === "blocked") {
        setBlocked(result.message);
        if (saved) setLeft(`${saved} ${label} didn’t start: ${result.message}`);
        notify(result.message);
      } else {
        setTyped(null);
        notify(`${label} started.`);
      }
    } finally {
      sending.current = false;
      setGoing(false);
    }
  }

  const questions = (
    <>
      {visit.ask && visit.customerId ? (
        <Suspense fallback={<SkeletonRows label="Loading the questions" rows={3} />}>
          <FormFill visitKey={visit.key} booking={visit.booking} visitRevision={visit.revision} formKey={visit.ask} permissions={permissions}
            onDone={() => {}} onCancel={() => {}} inline={{ handle: form, shared: {
              extra: Object.fromEntries(twice.map((field) => [field.key, field.choices?.includes(DISCUSS_ON_ARRIVAL) ? DISCUSS_ON_ARRIVAL : undefined])),
              onAnswers: copyToBooking,
            } }} />
        </Suspense>
      ) : null}
      {/* On the body map step its own pickers are the question. */}
      {before && !(visit.ask && visit.customerId && prepared === undefined) ? (
        <BeforeService prefix={`before-${visit.key}`} fields={before.fields} hide={[...twice.map((field) => field.key), ...(picks ? Object.keys(onMap) : [])]} gentle={gentle} answers={answers} onChange={type} />
      ) : null}
      {reading ? (
        <div role="status" className="grid gap-1 rounded-lg border border-destructive p-3 text-sm font-medium">
          <NewWarnings visit={visit} permissions={permissions} />
        </div>
      ) : null}
    </>
  );
  return { questions, go, check, busy: busy || going, error: error || blocked, unanswered, /** "Start anyway" is offered. */ short: short && !askBlocks && !reading, reading };
}
