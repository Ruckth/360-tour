import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { pressureAllowed } from "convex/shared/massagePressure";
import { MESSAGE_LANGUAGE_NAMES, MESSAGE_LANGUAGES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import type { FormQuestion as Question } from "convex/shared/visitActivities";
import { resortTodayIso } from "convex/shared/time";
import { answerProblem, closedByAnswers, HEALTH_CARD_FORMS, isSafetyQuestion, parseAnswerNumber, takesAnswer, warns, type AnswerValue } from "convex/shared/visitAnswers";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useContext, useImperativeHandle, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useStaffAccess } from "@/components/admin/staff-access";
import { errorText, refusalData } from "@/shared/format/errors";
import { staffDate, staffTime } from "@/shared/format/dates";
import { choiceFromMap } from "../steps/start-rules";
import { movedTo, useBookingMoved } from "../page/booking-moved";
import type { FormFillProps, FormSaved } from "../types";
import { translateFormText, useFormCopy, FORM_ENGLISH } from "./form-copy";
import { InStepContext } from "../steps/frame";
import StepActions from "../steps/StepActions";
import { MessageCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import FormQuestion, { type QuestionState } from "./FormQuestion";
import { useUploadCustomerFile } from "../files/upload";
import SignaturePad, { type SignatureHandle } from "./SignaturePad";
import { lockedWhile } from "../locked";

type Prepared = FunctionReturnType<typeof api.visits.answers.prepare>;
type Last = FunctionReturnType<typeof api.visits.answers.last>;

/**
 * Fills in one form, by staff or by the customer (see FormFillProps in ../types for the interface and an
 * example; tests/browser/customer-visit-fixture.tsx renders it at `?path=/admin/visit-form`). Missing
 * boxes turn red, answers from before belong to this customer only, safety answers are never carried
 * over without "Still true today", a signature is always drawn anew, leaving asks first, and a double
 * tap or retry lands once.
 */
export default function FormFill(props: FormFillProps) {
  const copy = useFormCopy(props.handedOver ? props.language ?? "en" : "en");
  return (
    <InlineErrorBoundary message="This form can’t be opened." resetKey={`${props.visitKey}:${props.formKey}:${!!props.handedOver}`}
      renderFallback={props.handedOver ? () => <GiveBack message={copy.ui.giveBack} onShown={props.onRefused} /> : undefined}>
      {HEALTH_CARD_FORMS.includes(props.formKey)
        ? <Closed message={props.handedOver ? copy.ui.giveBack : "Open this from the health card."} onClose={props.handedOver ? undefined : props.onCancel} />
        : <FormLoader {...props} />}
    </InlineErrorBoundary>
  );
}

/** Shown in place of a handed-over form that can’t be opened, as after the visit was given to somebody else. */
function GiveBack({ message, onShown }: { message: string; onShown?: () => void }) {
  const shown = useRef(onShown);
  useEffect(() => { shown.current?.(); }, []);
  return <Closed message={message} />;
}

function Closed({ message, onClose }: { message: string; onClose?: () => void }) {
  return (
    <div className="grid gap-3 p-1 text-sm">
      <p role="status">{message}</p>
      {onClose && <Button type="button" variant="outline" className="justify-self-start" onClick={onClose}>Close</Button>}
    </div>
  );
}

function FormLoader(props: FormFillProps) {
  const live = useQuery(api.visits.answers.prepare, { visit: props.visitKey, formKey: props.formKey, ...(props.handedTo ? { handedTo: props.handedTo } : {}) });
  /** The form as it opened. */
  const [first, setFirst] = useState(live);
  if (!first && live) setFirst(live);
  const [kept, setKept] = useState<Kept>();
  // Another customer or version meanwhile: what was typed stays on screen, and the server refuses the save.
  const form = live && first && (live.customerId !== first.customerId || live.version !== first.version) ? first : live;
  const copy = useFormCopy(props.handedOver ? props.language ?? "en" : "en");
  if (!form) return <SkeletonRows label="Loading the form" rows={4} />;
  const blocked = !form.customerId ? "Link a customer to this visit first."
    : !form.canFill ? "You don’t have the permission to fill in this form." : null;
  if (blocked) return <Closed message={props.handedOver ? copy.ui.giveBack : blocked} onClose={props.handedOver ? undefined : props.onCancel} />;
  // Changed in Settings since the form opened: the customer's own device isn't asked to sort that out.
  const newer = !props.handedOver && live && live.customerId === form.customerId && live.version !== form.version ? live : null;
  const load = newer ? (typed: Kept) => {
    const same = new Set(newer.questions.filter(question => form.questions.some(old => old.key === question.key && sameWording(old, question))).map(question => question.key));
    setKept({
      boxes: Object.fromEntries(Object.entries(typed.boxes).filter(([key]) => same.has(key))),
      carried: { waiting: typed.carried.waiting.filter(key => same.has(key)), confirmed: typed.carried.confirmed.filter(key => same.has(key)) },
    });
    setFirst(newer);
  } : undefined;
  // Another person, visit or version, or handing it over, starts an empty form: nothing typed for one is shown for another.
  return <FormBody key={`${props.visitKey}:${form.customerId}:${props.formKey}:${form.version}:${!!props.handedOver}`} {...props} customerId={form.customerId!} form={form} kept={kept} onLoad={load} />;
}

/** The latest answers, after the reading of health answers is on record. */
function useLastAnswers(customerId: Id<"customers">, formKey: string, form: Prepared, handedOver: boolean): Last | undefined {
  const open = useMutation(api.visits.health.open);
  const [opened, setOpened] = useState(false);
  const needsOpen = form.openHealth && !handedOver;
  useEffect(() => {
    if (!needsOpen) return;
    let live = true;
    // Refused (records just switched off, or no right to them): no answers from before.
    void open({ customerId }).then(() => { if (live) setOpened(true); }, () => {});
    return () => { live = false; };
  }, [open, customerId, needsOpen]);
  return useQuery(api.visits.answers.last, handedOver || needsOpen && !opened ? "skip" : { customerId, formKey });
}

const EMPTY: QuestionState = { value: "", detail: "" };

/** The form's pressure and scent boxes as this visit's body map fills them; only choices the form offers. */
function useMapChoices(visit: string, questions: readonly Question[], allowed: boolean): Record<string, QuestionState> {
  const asked = questions.filter(question => (question.key === "pressure" || question.key === "scent") && question.type === "choice" && question.sensitivity === "plain");
  const map = useQuery(api.visits.care.current, allowed && asked.length ? { visit } : "skip")?.map;
  return Object.fromEntries(asked.flatMap(question => {
    const value = choiceFromMap(question.choices, map?.[question.key as "pressure" | "scent"]);
    return value ? [[question.key, { ...EMPTY, value }]] : [];
  }));
}

function toValue(question: Question, text: string): AnswerValue | undefined {
  if (!text.trim()) return undefined;
  if (question.type === "yesNo") return text === "yes";
  if (question.type === "number") return parseAnswerNumber(text);
  return text.trim();
}
const shownValue = (value: AnswerValue) => typeof value === "boolean" ? value ? "Yes" : "No" : value;
const toText = (value: AnswerValue) => typeof value === "boolean" ? value ? "yes" : "no" : String(value);

/** What somebody else answered while this form was being filled in. */
function Meanwhile({ answers: { answers, questions, hidden, by, at } }: { answers: NonNullable<Last> }) {
  return (
    <div role="status" className="grid gap-1 rounded-lg border border-foreground p-3 text-sm">
      <p className="font-medium">{`Answered meanwhile${by ? ` by ${by}` : ""}${at !== null ? ` at ${staffTime(at)}` : ""}`}</p>
      <dl className="grid gap-1">
        {questions.filter(question => answers[question.key] !== undefined).map(question => (
          <div key={question.key} className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">{question.label}</dt><dd>{shownValue(answers[question.key])}</dd></div>
        ))}
      </dl>
      {hidden.length ? <p className="text-muted-foreground">Some answers aren’t shown to you.</p> : null}
      <p>Yours are below. Saving puts yours in their place.</p>
    </div>
  );
}

/** The same words, kind and choices: an answer to one still answers the other. */
const sameWording = (a: Question, b: Question) => a.label === b.label && a.type === b.type && JSON.stringify(a.choices ?? []) === JSON.stringify(b.choices ?? []);
type Carried = { waiting: string[]; confirmed: string[] };
/** What a form of an older version hands the new one: the boxes of the questions that didn't change. */
type Kept = { boxes: Record<string, QuestionState>; carried: Carried };

function FormBody({ visitKey, visitRevision, booking: onPage, customerId, formKey, permissions, onDone, onCancel, onRefused, handedOver = false, language: asked, form, inline, kept: typedBefore, onLoad }: FormFillProps & {
  customerId: Id<"customers">; form: Prepared;
  kept?: Kept; onLoad?: (typed: Kept) => void;
}) {
  const save = useMutation(api.visits.answers.save);
  const inStep = useContext(InStepContext);
  const upload = useUploadCustomerFile();
  const recordsOn = useStaffAccess().customerSwitches?.health === true;
  const last = useLastAnswers(customerId, formKey, form, handedOver);
  /** Refused because of newer answers: those are shown, and the next Save is made over them. */
  const [behind, setBehind] = useState(false);
  // Another visit may have been answered since the ones a save is made over.
  const other = useQuery(api.visits.answers.last, behind && form.newest && last && last.id !== form.newest ? { customerId, formKey, answerId: form.newest } : "skip");
  const meanwhile = behind && form.newest ? last?.id === form.newest ? last : other : null;
  const [language, setLanguage] = useState<MessageLanguage>(handedOver ? asked ?? "en" : "en");
  const copy = useFormCopy(language);
  const [boxes, setBoxes] = useState<Record<string, QuestionState>>(typedBefore?.boxes ?? {});
  /** Safety answers filled in from last time and not yet confirmed today, and those confirmed. */
  const [today] = useState(() => resortTodayIso());
  const answeredToday = (from: NonNullable<Last>) => from.at !== null && resortTodayIso(from.at) === today;
  const [carried, setCarried] = useState<Carried>(typedBefore?.carried ?? { waiting: [], confirmed: [] });
  /** Asked afresh by "Same as last time": the words changed since. */
  const [reworded, setReworded] = useState<string[]>([]);
  /** What is on screen is stored as an unfinished set. */
  const [kept, setKept] = useState(false);
  const [replaces, setReplaces] = useState<Id<"visitFormAnswers"> | null>(null);
  const [ink, setInk] = useState(false);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const pad = useRef<SignatureHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  /** One key per content, so a double tap or a retry after a lost answer lands once. */
  const operation = useRef<{ key: string } | null>(null);
  /** The picture of what is on the pad now, sent once however often Save is tried. */
  const drawn = useRef<{ png: Blob; fileId?: Id<"customerFiles"> } | null>(null);
  const busy = useRef(false);
  const stored = useRef("");
  /** The newest answers of this visit there were when typing began; until then whatever is newest is on screen. */
  const seenAnswer = useRef<Prepared["newest"] | undefined>(undefined);
  /** The day and service it was opened for, when the page around it doesn't say. */
  const [own, setOwn] = useState(form.booking);
  const booking = onPage ?? own;
  const bookingMoved = useBookingMoved();
  const typing = () => { if (seenAnswer.current === undefined) seenAnswer.current = form.newest; };

  const dirty = !done && !kept && (ink || Object.values(boxes).some(box => box.value || box.detail));
  const { confirmDiscard } = useUnsavedGuard(dirty);
  const t = (source: string) => translateFormText(copy, source);
  // Pressure and scent are chosen once: what this visit's body map holds shows as chosen here, without a tap.
  const mapped = useMapChoices(visitKey, form.questions, !handedOver && (permissions.includes("care") || permissions.includes("treat")));
  const box = (key: string) => boxes[key] ?? mapped[key] ?? EMPTY;
  const untouched = !Object.keys(boxes).length;
  const signature = form.questions.find(question => question.type === "signature");
  const problems = new Map(form.questions.flatMap(question => {
    const problem = answerProblem(question, toValue(question, box(question.key).value));
    const detail = warns(question) && box(question.key).value === "yes" && !box(question.key).detail.trim();
    return problem || detail ? [[question.key, { problem, detail }] as const] : [];
  }));
  const signatureMissing = !!signature && !ink;
  const toFix = problems.size + (signatureMissing ? 1 : 0) + (carried.waiting.length ? 1 : 0);
  /** Still to be asked, shown over questions asked on a step. */
  const left = [...problems.values()].filter(({ problem }) => problem === "missing").length;
  const answers: Record<string, AnswerValue> = {};
  for (const question of form.questions) {
    const value = takesAnswer(question) ? toValue(question, box(question.key).value) : undefined;
    if (value !== undefined) answers[question.key] = value;
  }
  const closing = closedByAnswers(form.questions, answers, !!form.keepsHealth);
  const closingTexts = form.warnings.filter(warning => closing.includes(warning.questionKey)).map(warning => warning.text);
  // Without `care` the earlier warnings aren't sent, so this can only say what a No does.
  const mayClose = !permissions.includes("care") && closing.length > 0;
  const gentleChoice = (question: Question) => form.gentle && question.key === "pressure" && !!question.choices?.includes("Gentle");

  function change(key: string, next: Partial<QuestionState>) {
    typing();
    operation.current = null;
    setKept(false);
    setError("");
    setBoxes(current => ({ ...current, [key]: { ...EMPTY, ...current[key], ...next } }));
    // Answered by hand: no longer a carried-over answer.
    if (next.value !== undefined) setCarried(current => ({ waiting: current.waiting.filter(item => item !== key), confirmed: current.confirmed.filter(item => item !== key) }));
  }

  /** Kept only as "all clear" (health records off): every warning question of that version was answered No. */
  const wasClear = (from: NonNullable<Last>) => from.outcome === "clear" && from.complete;

  /** `confirmed`: the tap itself says it is all still true today. */
  function sameAnswers(from: NonNullable<Last>, confirmed = false) {
    typing();
    operation.current = null;
    const next: Record<string, QuestionState> = {};
    const waiting: string[] = [];
    const sameDay = answeredToday(from);
    const changed: string[] = [];
    for (const question of form.questions) {
      const then = from.questions.find(item => item.key === question.key);
      const value = from.answers[question.key] ?? (then && wasClear(from) && warns(question) && warns(then) ? false : undefined);
      // Last time's choice doesn't replace the one on today's body map.
      if (mapped[question.key]) continue;
      // A safety answer only answers the question it was given to.
      if (takesAnswer(question) && isSafetyQuestion(question) && !(then && sameWording(then, question))) { changed.push(question.key); continue; }
      if (value === undefined || !takesAnswer(question)) continue;
      // A choice that is gone since then is asked again.
      if (question.type === "choice" && !question.choices?.includes(String(value))) continue;
      // Firmer than a doctor's rule allows: left empty.
      if (gentleChoice(question) && !pressureAllowed(String(value), true)) continue;
      next[question.key] = { ...EMPTY, value: toText(value) };
      if (!sameDay && isSafetyQuestion(question)) waiting.push(question.key);
    }
    setReworded(changed);
    setKept(false);
    setBoxes(current => ({ ...current, ...next }));
    setCarried(confirmed ? { waiting: [], confirmed: waiting } : { waiting, confirmed: [] });
    if (sameDay && from.date === form.date) setReplaces(from.id);
  }

  /**
   * False: something is missing or wrong, and is now marked and on screen. An unfinished set may leave
   * questions open, never a Yes without its words or a value that can't be saved.
   */
  function ready(partial = false) {
    const wrong = partial ? [...problems].find(([, { problem, detail }]) => detail || problem && problem !== "missing")?.[0] : undefined;
    if (partial ? !wrong : !toFix) return true;
    flushSync(() => setTried(true));
    const first = root.current?.querySelector<HTMLElement>(wrong ? `[data-question="${wrong}"]` : "[data-problem]");
    first?.scrollIntoView({ block: "center", behavior: "instant" });
    first?.querySelector<HTMLElement>("input, textarea, button, canvas")?.focus({ preventScroll: true });
    return false;
  }

  async function submit(partial = false): Promise<(FormSaved & { fresh: boolean }) | "nothing" | null> {
    if (busy.current || !ready(partial)) return null;
    // A safety answer from last time that nobody confirmed today was not answered.
    const sent = partial ? Object.fromEntries(Object.entries(answers).filter(([key]) => !carried.waiting.includes(key))) : answers;
    // What only the body map said is no answer anybody gave: it is never stored as an unfinished set on its own.
    if (partial && !Object.keys(sent).some(key => !untouched || !mapped[key])) return "nothing";
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      operation.current ??= { key: crypto.randomUUID() };
      const attempt = operation.current;
      if (signature && !drawn.current) {
        const png = await pad.current?.toPng();
        if (!png) throw new Error("No signature");
        drawn.current = { png };
      }
      const picture = signature ? drawn.current! : null;
      if (picture) picture.fileId ??= await upload({ customerId, source: picture.png, purpose: { kind: "signature", area: form.area, visit: visitKey, booking } });
      const details: Record<string, string> = {};
      for (const question of form.questions) {
        if (warns(question) && sent[question.key] === true) details[question.key] = box(question.key).detail.trim();
      }
      const result = await save({
        visit: visitKey, seen: { customerId, booking, revision: visitRevision }, formKey, version: form.version, answers: sent, details,
        // The language really on screen: English stays when the chosen one couldn't be loaded.
        language: copy === FORM_ENGLISH ? "en" : language,
        carried: partial ? carried.confirmed : [...carried.waiting, ...carried.confirmed], confirmed: carried.confirmed, operationKey: attempt.key,
        seenAnswer: seenAnswer.current === undefined ? form.newest : seenAnswer.current,
        ...(picture ? { signatureFileId: picture.fileId } : {}), ...(replaces ? { replaces } : {}), ...(partial ? { partial } : {}), ...(handedOver ? { handedOver } : {}),
      });
      flushSync(() => partial ? setKept(true) : setDone(true));
      const saved = { kept: result.kept, visitRevision: result.visitRevision, warningIds: result.warningIds, fresh: stored.current !== attempt.key };
      stored.current = attempt.key;
      seenAnswer.current = result.answerId;
      setBehind(false);
      if (!partial) onDone(result.answerId, saved);
      return saved;
    } catch (failure) {
      const code = refusalData(failure)?.code;
      // Refused: too old, or used. The next Save sends the pad's picture afresh.
      if (code === "invalid_signature") drawn.current = null;
      // The customer reads their own language, never a staff sentence: try again, or, when this form can't
      // be saved any more, give the device back. What they typed stays either way.
      if (handedOver) onRefused?.();
      else if (code === "answers_changed") {
        seenAnswer.current = undefined;
        setBehind(true);
      } else {
        bookingMoved(failure);
        setOwn(now => movedTo(failure) ?? now);
      }
      setError(!handedOver ? errorText(failure, copy.ui.couldNotSave) : code && code !== "invalid_signature" ? copy.ui.giveBack : copy.ui.couldNotSave);
      return null;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function cancel() {
    if (await confirmDiscard()) {
      flushSync(() => setDone(true));
      onCancel();
    }
  }

  useImperativeHandle(inline?.handle, () => ({ complete: () => !toFix, ready, save: submit }));
  const shared = inline?.shared;
  // Until something is tapped, the map's choice reaches the booking's answers only when nothing else is left to
  // ask: opening the step is not a change that leaving the page has to ask about.
  const told = (key: string) => untouched && mapped[key] && left > 0 ? "" : box(key).value;
  const sharedNow = JSON.stringify(Object.keys(shared?.extra ?? {}).map(key => [key, told(key)]));
  const tell = useRef(shared?.onAnswers);
  useEffect(() => { tell.current = shared?.onAnswers; });
  useEffect(() => {
    tell.current?.(Object.fromEntries((JSON.parse(sharedNow) as [string, string][]).map(([key, value]) => [key, value || undefined])));
  }, [sharedNow]);

  if (done && handedOver) return (
    <div role="status" lang={language} className="grid gap-2 py-10 text-center">
      <p className="text-2xl font-semibold">{copy.ui.thankYou}</p>
      <p className="text-sm text-muted-foreground">{copy.ui.giveBack}</p>
    </div>
  );

  const sameDay = !!last && answeredToday(last);
  const readable = !!last && (Object.keys(last.answers).length > 0 || wasClear(last));
  return (
    <div ref={root} {...lockedWhile(saving)} lang={language} className={cn("grid min-w-0", inline ? "gap-3" : "gap-5")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {inline ? <><h3 className="flex items-center gap-2 text-sm font-semibold"><MessageCircle aria-hidden className="size-4" />{`Ask ${form.customerName?.split(" ")[0] ?? "them"}`}</h3><p aria-live="polite" className="text-xs text-muted-foreground">{left ? `${left} left` : ""}</p></> : <h3 className="text-lg font-semibold">{t(form.name)}</h3>}
        {handedOver && (
          <SelectField aria-label={copy.ui.language} className="w-40 pointer-coarse:min-h-11" value={language} onValueChange={value => setLanguage(value as MessageLanguage)}
            options={MESSAGE_LANGUAGES.map(value => ({ value, label: MESSAGE_LANGUAGE_NAMES[value] }))} />
        )}
      </div>
      {onLoad && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
          <p>This form has new questions.</p>
          <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => onLoad({ boxes, carried })}>Load the new questions</Button>
        </div>
      )}
      {!handedOver && (
        <>
          {form.booked.length > 0 && (
            <dl className="grid gap-1 rounded-lg bg-muted p-3 text-sm">
              <p className="font-medium">Already answered for this booking</p>
              {form.booked.map(item => (
                <div key={item.label} className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">{item.label}</dt><dd>{shownValue(item.value)}</dd></div>
              ))}
            </dl>
          )}
          {meanwhile && <Meanwhile answers={meanwhile} />}
          {last && readable && !replaces && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
              <p>{sameDay && last.at !== null ? `Answered today at ${staffTime(last.at)} by ${last.by}.` : last.at !== null ? `Last answered on ${staffDate(last.at)}.` : "Answered before."}{inline && !sameDay ? " Tap when they say nothing has changed." : ""}</p>
              <Button type="button" size="sm" variant="outline" className={inline ? "min-h-11" : undefined} onClick={() => sameAnswers(last, !!inline)}>{sameDay ? "Change these answers" : inline ? "Same as last time" : "Same answers"}</Button>
            </div>
          )}
          {last && !readable && <p className="text-sm text-muted-foreground">Answered{last.at !== null ? ` on ${staffDate(last.at)}` : " before"}{last.outcome ? last.outcome === "clear" ? ": all clear" : ": needs care" : ""}.</p>}
          {!form.keepsHealth && form.questions.some(question => question.sensitivity === "health" && takesAnswer(question)) && (
            <p role="status" className="text-sm text-muted-foreground">
              {/* Records on, so what is missing is this customer's agreement. */}
              {recordsOn ? `${form.customerName?.split(" ")[0] ?? "The customer"} hasn’t agreed to us keeping health answers, so only that they were asked is stored.`
                : "Health answers aren’t stored now, only that they were asked."}
            </p>
          )}
        </>
      )}
      {form.questions.map(question => question.type === "signature" ? (
        <div key={question.key} data-problem={tried && signatureMissing || undefined} className="grid gap-2">
          <p className={`text-sm font-medium${tried && signatureMissing ? " text-destructive" : ""}`}>
            {copy.ui.signature}{form.customerName ? `, ${form.customerName}` : ""}
          </p>
          <SignaturePad ref={pad} label={copy.ui.signatureArea} hint={copy.ui.signHere} clearLabel={copy.ui.clear} invalid={tried && signatureMissing}
            onInk={value => { typing(); operation.current = null; drawn.current = null; setInk(value); }} />
        </div>
      ) : (
        <FormQuestion key={question.key} question={shared?.extra[question.key] ? { ...question, choices: [...question.choices ?? [], shared.extra[question.key]!] } : question} copy={copy} state={box(question.key)}
          problem={tried ? problems.get(question.key)?.problem ?? null : null} detailMissing={tried && !!problems.get(question.key)?.detail}
          only={gentleChoice(question) ? "Gentle" : undefined}
          note={handedOver ? undefined : gentleChoice(question) ? "Gentle only: a doctor’s rule." : reworded.includes(question.key) ? "New wording" : !boxes[question.key] && mapped[question.key] ? "From the body map" : undefined}
          row={!!inline}
          onChange={next => change(question.key, next)} />
      ))}
      {carried.waiting.length > 0 && (
        <div data-problem={tried || undefined} role="group" aria-label="Safety answers from last time"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm ${tried ? "border-destructive" : "border-border"}`}>
          <p>Ask the safety questions again.</p>
          <Button type="button" size="sm" onClick={() => { operation.current = null; setKept(false); setCarried(current => ({ waiting: [], confirmed: current.waiting })); }}>Still true today</Button>
        </div>
      )}
      {!handedOver && (closingTexts.length > 0 || mayClose) && (
        <p role="status" className="rounded-lg bg-muted p-3 text-sm">
          {closingTexts.length ? `Saving closes the warning: ${closingTexts.join("; ")}.` : "A No closes an earlier warning from the same question."}
        </p>
      )}
      {inline ? <p role="alert" className="text-sm text-destructive empty:hidden">{error || (tried && toFix ? copy.ui.fillMissing : "")}</p> : inStep && !handedOver ? (
        // The step's buttons are one row at the foot of its card, so this form's Save is there with them.
        <StepActions error={error || (tried && toFix ? copy.ui.fillMissing : "")} secondary={<Button type="button" variant="ghost" onClick={() => void cancel()}>Cancel</Button>}>
          <Button type="button" disabled={saving} onClick={() => void submit()}>{saving ? copy.ui.saving : copy.ui.save}</Button>
        </StepActions>
      ) : (
        <StickyActionBar className="justify-end">
          <p role="status" aria-live="polite" className="mr-auto min-w-0 text-sm text-destructive">{error || (tried && toFix ? copy.ui.fillMissing : "")}</p>
          {!handedOver && <Button type="button" variant="ghost" onClick={() => void cancel()}>Cancel</Button>}
          <Button type="button" disabled={saving} onClick={() => void submit()} className={handedOver ? "w-full" : undefined}>
            {saving ? copy.ui.saving : copy.ui.save}
          </Button>
        </StickyActionBar>
      )}
    </div>
  );
}
