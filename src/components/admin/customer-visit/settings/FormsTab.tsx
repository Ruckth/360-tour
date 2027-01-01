import { api } from "convex/_generated/api";
import { builtInQuestion, warns } from "convex/shared/visitAnswers";
import { PRESET_FORMS, SENSITIVITIES, type FormConfig, type FormQuestion as Question, type Sensitivity } from "convex/shared/visitActivities";
import { useMutation, useQuery } from "convex/react";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { Toast, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import Section, { Chips, ItemList, MoveButtons, moved, SaveBar, selectClass, SwitchRow, useDraft } from "./parts";
import TryForm from "./TryForm";
import { lockedWhile } from "../locked";

type Draft = Pick<FormConfig, "name" | "kind" | "again" | "need" | "staffOnly" | "mustAnswer" | "activityKeys" | "order" | "questions">;

const AGAIN = [["visit", "At every visit"], ["year", "Once a year"], ["once", "One time"], ["never", "Only when staff open it"]] as const;
const TYPE_WORDS: Record<Question["type"], string> = {
  yesNo: "Yes or no", choice: "Choose one", number: "Number", line: "Short text", text: "Long text", info: "Text to read", signature: "Signature",
};
const PRIVACY_WORDS: Record<Sensitivity, string> = {
  plain: "Anyone with the form", care: "Care note readers", health: "Health result readers",
};

/** A new question; keys are made once and never reused, so old answers stay with their question. */
function newQuestion(type: Question["type"]): Question {
  const key = `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const label = type === "signature" ? "Signature" : "";
  return { key, label, type, sensitivity: "plain", ...(type === "choice" ? { choices: ["", ""] } : {}) };
}

function draftOf({ name, kind, again, need, staffOnly, mustAnswer, activityKeys, order, questions }: FormConfig): Draft {
  return { name, kind, again, need, staffOnly, mustAnswer, activityKeys, order, questions };
}

const blankForm = (order: number): Draft => ({ name: "", kind: "questions", again: "never", need: "forms", staffOnly: false, mustAnswer: false, activityKeys: [], order, questions: [] });

export default function FormsTab() {
  const forms = useQuery(api.visits.forms.list, {});
  const activities = useQuery(api.visits.activities.list, {});
  const save = useMutation(api.visits.forms.save);
  const archive = useMutation(api.visits.forms.archive);
  const toast = useToast();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const discardRef = useRef<() => Promise<boolean>>(async () => true);

  if (!forms || !activities) return <SkeletonRows label="Loading forms" rows={5} />;
  const live = forms.filter(form => !form.archived);
  const removed = forms.filter(form => form.archived);
  const current = selected === "" ? null : live.find(form => form.key === selected) ?? live[0];
  const activityNames = (keys: readonly string[]) => keys.map(key => activities.find(activity => activity.key === key && !activity.archived)?.name).filter(Boolean).join(", ");

  async function pick(key: string) {
    if (key !== (current?.key ?? "") && await discardRef.current()) setSelected(key);
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <p className="text-sm text-muted-foreground lg:col-span-2">Handing a form to a customer locks the staff pages in this browser until you unlock them. It does not lock the device or its other apps.</p>
      <ItemList label="Forms" selected={current?.key ?? null} onSelect={key => void pick(key)}
        items={live.map(form => ({ key: form.key, name: form.name, note: activityNames(form.activityKeys) || "Not used" }))}>
        <Button type="button" size="sm" variant="ghost" className="-ml-3 justify-self-start" onClick={() => void pick("")}><Plus aria-hidden className="size-4" />New form</Button>
        {removed.length > 0 && (
          <div className="grid gap-1 pt-2">
            <p className="text-xs font-medium text-muted-foreground">Removed</p>
            {removed.map(form => (
              <div key={form.key} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">{form.name}</span>
                <Button type="button" size="sm" variant="ghost" aria-label={`Bring back ${form.name}`} onClick={async () => {
                  setError("");
                  try { await archive({ key: form.key, expectedRevision: form.revision, archived: false }); setSelected(form.key); }
                  catch (failure) { setError(errorText(failure, "Couldn’t bring it back. Try again.")); }
                }}>Bring back</Button>
              </div>
            ))}
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </ItemList>
      <FormEditor key={current?.key ?? "new"} form={current ?? null} discardRef={discardRef}
        activities={activities.filter(activity => !activity.archived).map(activity => ({ value: activity.key, label: activity.name }))}
        initial={current ? draftOf(current) : blankForm(0)}
        onSave={async (draft, revision) => {
          const { questions, ...fields } = draft;
          const made = await save({ key: current?.key ?? null, expectedRevision: revision, form: fields, questions });
          setSelected(made.key);
          toast.show(`${draft.name.trim()} saved`);
        }}
        onRemove={async () => {
          if (!current) return;
          await archive({ key: current.key, expectedRevision: current.revision, archived: true });
          toast.show(`${current.name} removed`, { label: "Undo", run: () => archive({ key: current.key, expectedRevision: current.revision + 1, archived: false }) });
        }} />
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </div>
  );
}

function FormEditor({ form, initial, activities, discardRef, onSave, onRemove }: {
  form: FormConfig | null; initial: Draft; activities: readonly { value: string; label: string }[];
  discardRef: { current: () => Promise<boolean> };
  onSave: (draft: Draft, revision: number) => Promise<void>; onRemove: () => Promise<void>;
}) {
  const { draft, revision, dirty, set, saved, reset, stale } = useDraft(initial, form?.revision ?? 0);
  const { confirmDiscard } = useUnsavedGuard(dirty, { search: ["tab"] });
  useEffect(() => { discardRef.current = confirmDiscard; }, [discardRef, confirmDiscard]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [trying, setTrying] = useState(false);
  const confirm = useConfirm();
  const locked = form?.locked ?? false;
  const added = !!form && !PRESET_FORMS.some(item => item.key === form.key);
  const change = (next: Partial<Draft>) => { setError(""); set(current => ({ ...current, ...next })); };
  const changeQuestion = (index: number, next: Partial<Question>) => change({ questions: draft.questions.map((question, at) => at === index ? { ...question, ...next } : question) });
  const signed = draft.questions.some(question => question.type === "signature");
  // A removed built-in question comes back under its own key, with its warning and privacy.
  const removedBuiltIns = locked ? [] : (PRESET_FORMS.find(item => item.key === form?.key)?.questions ?? [])
    .filter(item => !draft.questions.some(question => question.key === item.key) && !(item.type === "signature" && signed));

  /** What stops working with this form as it is, asked before saving. */
  function agreeToSave() {
    const stops = locked ? [] : [
      ...draft.questions.some(warns) ? [] : ["No answer on this form will open a warning."],
      ...draft.activityKeys.some(key => activities.some(activity => activity.value === key)) ? [] : ["No visit will ask for this form, and no start will wait for it."],
    ];
    return stops.length ? confirm({ title: "Save this form?", description: stops.join(" "), confirmLabel: "Save anyway", cancelLabel: "Keep editing" }) : Promise.resolve(true);
  }

  async function run(work: () => Promise<void>) {
    setSaving(true); setError("");
    try { await work(); }
    catch (failure) { setError(errorText(failure, "Couldn’t save. Try again.")); }
    finally { setSaving(false); }
  }

  return (
    <div {...lockedWhile(saving)} className="grid min-w-0 content-start gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold [overflow-wrap:anywhere]">{form?.name ?? "New form"}</h3>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={!draft.questions.length} onClick={() => setTrying(true)}>Try it</Button>
          {added && <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={async () => {
            if (dirty && !await confirmDiscard()) return;
            void run(async () => { flushSync(reset); await onRemove(); });
          }}><Trash2 aria-hidden className="size-4" />Remove</Button>}
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Section title="Use">
          <label className="grid gap-1 text-sm font-medium">Name<Input maxLength={60} value={draft.name} onChange={event => change({ name: event.target.value })} /></label>
          <div className="grid gap-1.5">
            <p className="text-sm font-medium">Use it in</p>
            <Chips label="Use it in" options={activities} selected={draft.activityKeys}
              onToggle={key => change({ activityKeys: draft.activityKeys.includes(key) ? draft.activityKeys.filter(item => item !== key) : [...draft.activityKeys, key] })} />
          </div>
          <div className="grid gap-1.5">
            <p className="text-sm font-medium">Who can fill it in</p>
            <ToggleGroup variant="segmented" aria-label="Who can fill it in" sizing="fit" value={draft.need} disabled={locked} onValueChange={need => change({ need })}>
              <ToggleGroupItem value="forms">People with forms</ToggleGroupItem>
              <ToggleGroupItem value="healthAdd">Only people who add health results</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {!draft.staffOnly && (
            <>
              <div className="grid gap-1.5">
                <p className="text-sm font-medium">Remind staff</p>
                <ToggleGroup variant="segmented" aria-label="Remind staff" sizing="fit" value={draft.again} onValueChange={again => change({ again })}>
                  {AGAIN.map(([value, label]) => <ToggleGroupItem key={value} value={value}>{label}</ToggleGroupItem>)}
                </ToggleGroup>
              </div>
              <SwitchRow label="Must answer" note="A visit can’t start while this is missing. Off: staff are stopped once and may start." checked={draft.mustAnswer} onChange={mustAnswer => change({ mustAnswer })} />
            </>
          )}
        </Section>
        <Section title="Questions">
          {locked && <p className="text-sm text-muted-foreground">These answers feed the charts and the doctor’s plan, so the questions are fixed.</p>}
          <ol className="grid divide-y divide-border">
            {draft.questions.map((question, index) => {
              // Once a health question, always one; a built-in one never goes below how it was built.
              const least = form?.questions.find(item => item.key === question.key)?.sensitivity === "health" ? "health"
                : form ? builtInQuestion(form.key, question.key)?.sensitivity ?? "plain" : "plain";
              const name = question.label.trim() || `question ${index + 1}`;
              return (
                <li key={question.key} className="grid gap-2 py-3">
                  <div className="flex flex-wrap items-start justify-end gap-1 sm:flex-nowrap">
                    <div className="grid min-w-0 basis-full gap-1 sm:flex-1 sm:basis-0">
                      {locked ? <p className="text-sm">{question.label}</p>
                        : question.type === "info" ? <Textarea aria-label={`Question ${index + 1}`} rows={3} maxLength={2000} value={question.label} onChange={event => changeQuestion(index, { label: event.target.value })} />
                          : question.type === "signature" ? <p className="text-sm">Signature</p>
                            : <Textarea aria-label={`Question ${index + 1}`} rows={Math.max(1, Math.ceil(question.label.length / 30))} maxLength={300} value={question.label}
                              // One line of words that wraps: it grows to show them all, and takes no new line.
                              className="min-h-10 resize-none [field-sizing:content] pointer-coarse:min-h-11"
                              onChange={event => changeQuestion(index, { label: event.target.value.replace(/[\r\n]+/g, " ") })} />}
                      <p className="text-xs text-muted-foreground">{TYPE_WORDS[question.type]}{question.unit ? `, ${question.unit}` : ""}</p>
                    </div>
                    {!locked && (
                      <>
                        <MoveButtons name={name} first={index === 0} last={index === draft.questions.length - 1} onMove={by => change({ questions: moved(draft.questions, index, by) })} />
                        <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${name}`} onClick={() => change({ questions: draft.questions.filter((_, at) => at !== index) })}><Trash2 aria-hidden className="size-4" /></Button>
                      </>
                    )}
                  </div>
                  {!locked && question.type === "choice" && (
                    <Input aria-label={`Choices for question ${index + 1}, separated by commas`} placeholder="Choices, separated by commas" value={(question.choices ?? []).join(", ").replace(/^, $/, "")}
                      onChange={event => changeQuestion(index, { choices: event.target.value.split(",").map(choice => choice.replace(/^\s+/, "")) })} />
                  )}
                  {!locked && question.type === "number" && (
                    <div className="flex flex-wrap gap-2">
                      <Input aria-label={`Unit for question ${index + 1}`} placeholder="Unit" maxLength={12} className="max-w-24" value={question.unit ?? ""} onChange={event => changeQuestion(index, { unit: event.target.value })} />
                      {(["min", "max"] as const).map(limit => (
                        <Input key={limit} type="number" aria-label={`${limit === "min" ? "Lowest" : "Highest"} number for question ${index + 1}`} placeholder={limit === "min" ? "Lowest" : "Highest"} className="max-w-28"
                          value={question[limit] ?? ""} onChange={event => changeQuestion(index, { [limit]: event.target.value === "" ? undefined : Number(event.target.value) })} />
                      ))}
                    </div>
                  )}
                  {!locked && question.type === "yesNo" && (
                    <div className="grid gap-1">
                      <SwitchRow label="Yes becomes a warning" note="Shown at every visit until someone closes it." checked={question.warning !== undefined}
                        onChange={on => changeQuestion(index, on ? { warning: question.label.replace(/\?$/, "").slice(0, 100), sensitivity: question.sensitivity === "plain" ? "health" : question.sensitivity } : { warning: undefined })} />
                      {question.warning !== undefined && <Input aria-label={`Warning for question ${index + 1}`} maxLength={100} value={question.warning} onChange={event => changeQuestion(index, { warning: event.target.value })} />}
                    </div>
                  )}
                  {!locked && question.type !== "info" && question.type !== "signature" && (
                    <SelectField aria-label={`Who can read the answer to question ${index + 1}`} className={`${selectClass} justify-self-start`} value={question.sensitivity}
                      onValueChange={value => changeQuestion(index, { sensitivity: value as Sensitivity })}
                      options={SENSITIVITIES.map(value => ({ value, label: PRIVACY_WORDS[value], disabled: SENSITIVITIES.indexOf(value) < SENSITIVITIES.indexOf(least) }))} />
                  )}
                  {locked && warns(question) && <p className="text-xs text-muted-foreground">Yes becomes a warning.</p>}
                </li>
              );
            })}
          </ol>
          {!draft.questions.length && <p className="text-sm text-muted-foreground">No questions yet.</p>}
          {!locked && (
            <div className="grid gap-1.5">
              <p className="text-xs font-semibold text-muted-foreground">Add a question</p>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(TYPE_WORDS) as Question["type"][]).filter(type => type !== "signature" || !signed && !draft.staffOnly).map(type => (
                  <Button key={type} type="button" size="sm" variant="secondary" onClick={() => change({ questions: [...draft.questions, newQuestion(type)] })}>{TYPE_WORDS[type]}</Button>
                ))}
                {removedBuiltIns.map(item => (
                  <Button key={item.key} type="button" size="sm" variant="secondary" className="h-auto min-h-9 whitespace-normal" onClick={() => change({ questions: [...draft.questions, item] })}>
                    Add back: {item.type === "info" ? "Text to read" : item.label}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </Section>
      </div>
      <SaveBar dirty={dirty} saving={saving} error={error} stale={stale} onReset={() => { setError(""); reset(); }}
        onSave={async () => {
          if (!await agreeToSave()) return;
          await run(async () => {
            await onSave(draft, revision);
            saved();
          });
        }} />
      {trying && <TryForm name={draft.name || "New form"} questions={draft.questions} onClose={() => setTrying(false)} />}
    </div>
  );
}
