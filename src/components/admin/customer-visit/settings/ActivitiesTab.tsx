import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { permissionLabel } from "@/components/admin/customer-visit/permission-labels";
import {
  GENERAL_ACTIVITY, presetOpensFor, PRESET_ACTIVITIES, STAY_ACTIVITY, VISIT_CARDS,
  type ActivityConfig, type FormConfig, type StepKind, type VisitCardId, type VisitStep,
} from "convex/shared/visitActivities";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeftRight, Eye, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePageSearchParams } from "@/platform/navigation";
import { flushSync } from "react-dom";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Toast, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import Link from "@/platform/link";
import { errorText } from "@/shared/format/errors";
import Section, { Chips, ItemList, MoveButtons, moved, SaveBar, selectClass, SwitchRow, useDraft } from "./parts";
import { lockedWhile } from "../locked";

type Options = FunctionReturnType<typeof api.visits.activities.options>;
type Draft = Omit<ActivityConfig, "key" | "archived" | "revision" | "saved">;

const SHOW = [["today", "A booking today"], ["year", "A visit in the last 12 months"], ["always", "Always, for every customer"]] as const;
const LAYOUT = [["wide", "Wide left"], ["even", "Even"], ["one", "One column"]] as const;
const STEP_WORDS: Record<StepKind, string> = {
  tick: "Tick it off", form: "Form", photo: "Take photos", note: "Write a note", body: "Body map",
  arrive: "Arrival", run: "Treatment timer", pay: "Checkout", key: "Key", register: "Guest registration",
};
/** "Opens as", by card; a card without several views has none. The card owns what each view shows. */
const CARD_VIEWS: Partial<Record<VisitCardId, readonly (readonly [string, string])[]>> = {
  cmp: [["two", "Side by side"], ["slide", "Slider"], ["fade", "Overlay"], ["all", "All dates"]],
  nums: [["trend", "Trend"], ["all", "All"], ["goal", "Goals"], ["table", "Table"]],
  lab: [["range", "Range"], ["time", "Over time"], ["table", "Table"]],
  scan: [["body", "Body"], ["sides", "Left, right"], ["table", "Table"]],
};

/** What the editor starts from. A built-in list that was never saved opens for services by their names. */
function draftOf(activity: ActivityConfig, activities: readonly ActivityConfig[], options: Options): Draft {
  const { key, archived: _archived, revision: _revision, saved, ...fields } = activity;
  void _archived; void _revision;
  if (saved) return fields;
  const taken = new Set(activities.filter(other => other.saved && !other.archived).flatMap(other => other.serviceIds));
  return { ...fields, serviceIds: options.services.filter(service => !taken.has(service.id) && presetOpensFor(key, service)).map(service => service.id) };
}

/** A new activity starts with General's steps and cards. */
function newDraft(name: string): Draft {
  const { key: _key, archived: _archived, revision: _revision, saved: _saved, ...general } = PRESET_ACTIVITIES.find(item => item.key === GENERAL_ACTIVITY)!;
  void _key; void _archived; void _revision; void _saved;
  return { ...general, name, show: "year", quickNotes: [] };
}

export default function ActivitiesTab() {
  const activities = useQuery(api.visits.activities.list, {});
  const options = useQuery(api.visits.activities.options, {});
  const forms = useQuery(api.visits.forms.list, {});
  const save = useMutation(api.visits.activities.save);
  const archive = useMutation(api.visits.activities.archive);
  const toast = useToast();
  // The visit page's "Layout" link names the activity it was opened from.
  const asked = usePageSearchParams().get("activity");
  const [selected, setSelected] = useState(asked ?? "massage");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const discardRef = useRef<() => Promise<boolean>>(async () => true);

  if (!activities || !options || !forms) return <SkeletonRows label="Loading activities" rows={5} />;
  const live = activities.filter(activity => !activity.archived);
  const removed = activities.filter(activity => activity.archived);
  const current = live.find(activity => activity.key === selected) ?? live[0];

  async function pick(key: string) {
    if (key !== current.key && await discardRef.current()) setSelected(key);
  }
  async function bringBack(activity: ActivityConfig) {
    setError("");
    try { await archive({ key: activity.key, expectedRevision: activity.revision, archived: false }); setSelected(activity.key); }
    catch (failure) { setError(errorText(failure, "Couldn’t bring it back. Try again.")); }
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <ItemList label="Activities" selected={current.key} onSelect={key => void pick(key)} items={live.map(activity => ({
        key: activity.key, name: activity.name,
        note: activity.key === GENERAL_ACTIVITY ? "Services in no activity" : activity.key === STAY_ACTIVITY ? "Villa stays" : servicesNote(draftOf(activity, activities, options).serviceIds.length),
      }))}>
        <Button type="button" size="sm" variant="ghost" className="-ml-3 justify-self-start" onClick={() => void discardRef.current().then(ok => { if (ok) setAdding(true); })}>
          <Plus aria-hidden className="size-4" />New activity
        </Button>
        {removed.length > 0 && (
          <div className="grid gap-1 pt-2">
            <p className="text-xs font-medium text-muted-foreground">Removed</p>
            {removed.map(activity => (
              <div key={activity.key} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">{activity.name}</span>
                <Button type="button" size="sm" variant="ghost" aria-label={`Bring back ${activity.name}`} onClick={() => void bringBack(activity)}>Bring back</Button>
              </div>
            ))}
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </ItemList>
      <ActivityEditor key={current.key} activity={current} activities={live} options={options} forms={forms} discardRef={discardRef}
        initial={draftOf(current, activities, options)}
        onSave={async (draft, revision) => {
          await save({ key: current.key, expectedRevision: revision, activity: draft });
          toast.show(`${draft.name} saved`);
        }}
        onRemove={async () => {
          await archive({ key: current.key, expectedRevision: current.revision, archived: true });
          toast.show(`${current.name} removed`, { label: "Undo", run: () => archive({ key: current.key, expectedRevision: current.revision + 1, archived: false }) });
        }} />
      {adding && <NewActivity onClose={() => setAdding(false)} onAdd={async name => {
        const made = await save({ key: null, expectedRevision: 0, activity: newDraft(name) });
        setSelected(made.key);
        toast.show(`${name} added`);
      }} />}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </div>
  );
}

const servicesNote = (count: number) => count === 1 ? "1 service" : `${count} services`;

function NewActivity({ onClose, onAdd }: { onClose: () => void; onAdd: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>New activity</DialogTitle><DialogDescription>Choose its services and steps after adding it.</DialogDescription></DialogHeader>
        <form {...lockedWhile(saving)} className="grid gap-3" onSubmit={async event => {
          event.preventDefault();
          if (!name.trim() || saving) return;
          setSaving(true); setError("");
          try { await onAdd(name.trim()); onClose(); }
          catch (failure) { setError(errorText(failure, "Couldn’t add it. Try again.")); setSaving(false); }
        }}>
          <label className="grid gap-1 text-sm font-medium">Name<Input autoFocus maxLength={40} value={name} onChange={event => setName(event.target.value)} /></label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={!name.trim() || saving} className="justify-self-end">Add activity</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ActivityEditor({ activity, activities, options, forms, initial, discardRef, onSave, onRemove }: {
  activity: ActivityConfig; activities: readonly ActivityConfig[]; options: Options; forms: readonly FormConfig[]; initial: Draft;
  discardRef: { current: () => Promise<boolean> };
  onSave: (draft: Draft, revision: number) => Promise<void>; onRemove: () => Promise<void>;
}) {
  const { draft, base, revision, dirty, set, saved, reset, stale } = useDraft(initial, activity.revision);
  // Layout is folded away (27), and open for whoever came by the visit page's “Layout” link. Folded, it still says it has changes.
  const [layoutOpen, setLayoutOpen] = useState(usePageSearchParams().get("activity") === activity.key);
  const layoutOf = (from: Draft) => JSON.stringify([from.layout, from.hideEmpty, from.cards]);
  const layoutChanged = layoutOf(draft) !== layoutOf(base);
  const { confirmDiscard } = useUnsavedGuard(dirty, { search: ["tab"] });
  useEffect(() => { discardRef.current = confirmDiscard; }, [discardRef, confirmDiscard]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [addingStep, setAddingStep] = useState(false);
  const fixed = activity.key === GENERAL_ACTIVITY || activity.key === STAY_ACTIVITY;
  const added = !PRESET_ACTIVITIES.some(item => item.key === activity.key);
  const example = options.examples.find(item => item.activityKey === activity.key);
  const change = (next: Partial<Draft>) => { setError(""); set(current => ({ ...current, ...next })); };
  const changeStep = (id: string, next: Partial<VisitStep>) => change({ steps: draft.steps.map(step => step.id === id ? { ...step, ...next } : step) });

  async function run(work: () => Promise<void>) {
    setSaving(true); setError("");
    try { await work(); }
    catch (failure) { setError(errorText(failure, "Couldn’t save. Try again.")); }
    finally { setSaving(false); }
  }
  const services = options.services.filter(service => service.active || draft.serviceIds.includes(service.id));
  const chosen = services.filter(service => draft.serviceIds.includes(service.id));
  const elsewhere = (id: Id<"services">) => activities.find(other => other.key !== activity.key && other.saved && other.serviceIds.includes(id));

  return (
    <div {...lockedWhile(saving)} className="grid min-w-0 content-start gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold [overflow-wrap:anywhere]">{activity.name}</h3>
        <div className="flex flex-wrap gap-2">
          {example && (
            <Button asChild size="sm" variant="ghost">
              <Link href={`/admin/customers/${example.customerId}?tab=visit`}><Eye aria-hidden className="size-4" />See it with {example.name.split(" ")[0]}</Link>
            </Button>
          )}
          {added && <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={async () => {
            if (dirty && !await confirmDiscard()) return;
            void run(async () => { flushSync(reset); await onRemove(); });
          }}><Trash2 aria-hidden className="size-4" />Remove</Button>}
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-2">
        <div className="grid min-w-0 content-start gap-4">
          <Section title="When it opens">
            {activity.key === GENERAL_ACTIVITY ? <p className="text-sm text-muted-foreground">Used when a booked service is in no activity.</p>
              : activity.key === STAY_ACTIVITY ? <p className="text-sm text-muted-foreground">Used for villa stays.</p> : (
                <>
                  <label className="grid gap-1 text-sm font-medium">Name<Input maxLength={40} value={draft.name} onChange={event => change({ name: event.target.value })} /></label>
                  <div className="grid gap-1.5">
                    <p className="text-sm font-medium">Opens for these services</p>
                    <Chips label="Opens for these services" selected={draft.serviceIds}
                      options={services.map(service => {
                        const other = elsewhere(service.id);
                        return { value: service.id, label: service.name, ...(other ? { note: ` in ${other.name}`, disabled: true } : {}) };
                      })}
                      onToggle={id => change({ serviceIds: draft.serviceIds.includes(id) ? draft.serviceIds.filter(item => item !== id) : [...draft.serviceIds, id] })} />
                  </div>
                </>
              )}
            {!fixed && (
              <div className="grid gap-1.5">
                <p className="text-sm font-medium">Show it when the customer has</p>
                <ToggleGroup variant="segmented" aria-label="Show it when the customer has" sizing="fit" value={draft.show} onValueChange={show => change({ show })}>
                  {SHOW.map(([value, label]) => <ToggleGroupItem key={value} value={value}>{label}</ToggleGroupItem>)}
                </ToggleGroup>
              </div>
            )}
          </Section>
          <Section title="Steps" action={<Button type="button" size="sm" variant="ghost" onClick={() => setAddingStep(true)}><Plus aria-hidden className="size-4" />Add step</Button>}>
            <SwitchRow label="Fill in the step on the page" note="Off opens it in a side panel." checked={draft.inPage} onChange={inPage => change({ inPage })} />
            <SwitchRow label="Stop before starting if a form is missing" note="Staff can still start. The visit then says what was missing." checked={draft.gate} onChange={gate => change({ gate })} />
            {!fixed && <SwitchRow label="May start while a doctor says to wait" note="For a check that lifts the doctor’s stop. Leave off for treatments." checked={draft.allowedDuringHold} onChange={allowedDuringHold => change({ allowedDuringHold })} />}
            <ul className="grid divide-y divide-border">
              {draft.steps.map((step, index) => {
                const form = forms.find(item => item.key === step.formKey);
                return (
                  <li key={step.id} className="grid gap-1 py-2">
                    <div className="flex items-center gap-1">
                      <span className={`min-w-0 flex-1 text-sm [overflow-wrap:anywhere]${step.on ? "" : " text-muted-foreground"}`}>
                        {step.label}
                        <span className="block text-xs text-muted-foreground">
                          {step.kind === "form" ? form && !form.archived ? `Form: ${form.name}` : "Form removed" : STEP_WORDS[step.kind]} · needs “{permissionLabel(step.need)}”
                        </span>
                      </span>
                      <MoveButtons name={step.label} first={index === 0} last={index === draft.steps.length - 1} onMove={by => change({ steps: moved(draft.steps, index, by) })} />
                      {step.own && <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${step.label}`} onClick={() => change({ steps: draft.steps.filter(item => item.id !== step.id) })}><Trash2 aria-hidden className="size-4" /></Button>}
                      <Switch aria-label={`Use the step ${step.label}`} checked={step.on} onCheckedChange={on => changeStep(step.id, { on })} />
                    </div>
                    {step.on && step.kind !== "pay" && !fixed && chosen.length > 1 && (
                      <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>For</span>
                        <SelectField aria-label={`Which services need ${step.label}`} className={selectClass}
                          value={step.onlyServiceIds?.length === 1 ? step.onlyServiceIds[0] : step.onlyServiceIds?.length || step.onlyWords ? "some" : ""}
                          onValueChange={value => {
                            const { onlyServiceIds: _ids, onlyWords: _words, ...rest } = step;
                            void _ids; void _words;
                            const id = value as Id<"services"> | "";
                            change({ steps: draft.steps.map(item => item.id !== step.id ? item : id ? { ...rest, onlyServiceIds: [id] } : rest) });
                          }}
                          options={[
                            { value: "", label: "All its services" },
                            ...(step.onlyWords || (step.onlyServiceIds?.length ?? 0) > 1 ? [{ value: "some", label: "Some services", disabled: true }] : []),
                            ...chosen.map(service => ({ value: service.id as string, label: `Only ${service.name}` })),
                          ]} />
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          </Section>
          <Section title="Quick notes">
            <p className="text-xs text-muted-foreground">Staff tap these instead of typing. One on each line.</p>
            <Textarea aria-label="Quick notes" rows={Math.max(5, draft.quickNotes.length + 1)} className="[field-sizing:content]" value={draft.quickNotes.join("\n")} onChange={event => change({ quickNotes: event.target.value.split("\n") })} />
          </Section>
        </div>
        <div role="group" aria-label="Layout" className="min-w-0 border-t border-border pt-1">
          <Disclosure open={layoutOpen} onOpenChange={setLayoutOpen} contentClassName="grid gap-3"
            label={<span className="text-base font-semibold">Layout</span>}
            hint={<>{cardCount(draft.cards.filter(card => card.on).length)} shown{layoutChanged && <NotSaved />}</>}>
          <ToggleGroup variant="segmented" aria-label="Columns" sizing="fit" value={draft.layout} onValueChange={layout => change({ layout })}>
            {LAYOUT.map(([value, label]) => <ToggleGroupItem key={value} value={value}>{label}</ToggleGroupItem>)}
          </ToggleGroup>
          <SwitchRow label="Hide empty cards" note="A card appears once there is something in it." checked={draft.hideEmpty} onChange={hideEmpty => change({ hideEmpty })} />
          <CardRows cards={draft.cards} saved={base.cards} oneColumn={draft.layout === "one"} onChange={cards => change({ cards })} />
          </Disclosure>
        </div>
      </div>
      <SaveBar dirty={dirty} saving={saving} error={error} stale={stale} onReset={() => { setError(""); reset(); }}
        onSave={() => void run(async () => {
          await onSave({ ...draft, quickNotes: draft.quickNotes.map(note => note.trim()).filter(Boolean) }, revision);
          saved();
        })} />
      {addingStep && <NewStep forms={forms} onClose={() => setAddingStep(false)} onAdd={step => change({ steps: [...draft.steps, step] })} />}
    </div>
  );
}

const cardCount = (count: number) => count === 1 ? "1 card" : `${count} cards`;
const NotSaved = () => <span className="font-medium text-foreground"> · Not saved</span>;

function CardRows({ cards, saved, oneColumn, onChange }: { cards: Draft["cards"]; saved: Draft["cards"]; oneColumn: boolean; onChange: (cards: Draft["cards"]) => void }) {
  // Opens by itself when a card is switched off, so the row moved there stays in view.
  const [offOpen, setOffOpen] = useState(false);
  const groups = oneColumn ? [{ label: "On the page", items: cards.filter(card => card.on) }]
    : [{ label: "Left column", items: cards.filter(card => card.on && card.column === "main") }, { label: "Right column", items: cards.filter(card => card.on && card.column === "side") }];
  const update = (id: VisitCardId, next: Partial<Draft["cards"][number]>) => onChange(cards.map(card => card.id === id ? { ...card, ...next } : card));
  /** Swaps a card with its neighbour in the same group; the list's order is the page's order. */
  const move = (items: Draft["cards"], index: number, by: -1 | 1) => {
    const a = items[index].id, b = items[index + by].id;
    const next = [...cards];
    const from = next.findIndex(card => card.id === a), to = next.findIndex(card => card.id === b);
    [next[from], next[to]] = [next[to], next[from]];
    onChange(next);
  };
  const off = cards.filter(card => !card.on);
  const offChanged = off.some(card => saved.find(item => item.id === card.id)?.on);
  const row = (card: Draft["cards"][number], items: Draft["cards"], index: number) => {
    const { label, need } = VISIT_CARDS[card.id];
    const views = CARD_VIEWS[card.id];
    return (
      <li key={card.id} className="grid gap-1 py-2">
        <div className="flex items-center gap-1">
          <span className={`min-w-0 flex-1 text-sm${card.on ? "" : " text-muted-foreground"}`}>
            {label}
            <span className="block text-xs text-muted-foreground">{need ? `Needs “${permissionLabel(need)}”` : "Everyone on the page"}</span>
          </span>
          {card.on && (
            <>
              <MoveButtons name={label} first={index === 0} last={index === items.length - 1} onMove={by => move(items, index, by)} />
              {!oneColumn && (
                <Button type="button" size="icon" variant="ghost" aria-label={`Move ${label} to the ${card.column === "main" ? "right" : "left"} column`}
                  onClick={() => update(card.id, { column: card.column === "main" ? "side" : "main" })}><ArrowLeftRight aria-hidden className="size-4" /></Button>
              )}
            </>
          )}
          <Switch aria-label={`Show ${label}`} checked={card.on} onCheckedChange={on => { if (!on) setOffOpen(true); update(card.id, { on }); }} />
        </div>
        {card.on && views && (
          <SelectField aria-label={`${label} opens as`} className={`${selectClass} justify-self-start`} value={card.view ?? views[0][0]} onValueChange={view => update(card.id, { view })}
            options={views.map(([value, name]) => ({ value, label: `Opens as ${name.toLowerCase()}` }))} />
        )}
      </li>
    );
  };
  return (
    <div className="grid gap-3">
      {groups.map(group => (
        <div key={group.label}>
          <p className="text-xs font-semibold text-muted-foreground">{group.label}</p>
          {group.items.length ? <ul className="grid divide-y divide-border">{group.items.map((card, index) => row(card, group.items, index))}</ul>
            : <p className="py-2 text-xs text-muted-foreground">Empty.</p>}
        </div>
      ))}
      {off.length > 0 && (
        <Disclosure open={offOpen} onOpenChange={setOffOpen} label="Not shown" hint={<>{cardCount(off.length)}{offChanged && <NotSaved />}</>}>
          <ul className="grid divide-y divide-border">{off.map((card, index) => row(card, off, index))}</ul>
        </Disclosure>
      )}
    </div>
  );
}

const OWN_KINDS = ["tick", "form", "photo", "note"] as const;
const newStepId = () => `s_${Date.now().toString(36)}`;

function NewStep({ forms, onClose, onAdd }: { forms: readonly FormConfig[]; onClose: () => void; onAdd: (step: VisitStep) => void }) {
  const live = forms.filter(form => !form.archived);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<(typeof OWN_KINDS)[number]>("tick");
  const [formKey, setFormKey] = useState(live[0]?.key ?? "");
  const form = live.find(item => item.key === formKey);
  const need = kind === "form" ? form?.need ?? "forms" : kind === "photo" ? "photoAdd" : kind === "note" ? "note" : "book";
  const button = kind === "form" ? "Fill in" : kind === "photo" ? "Take photos" : kind === "note" ? "Add note" : "Mark done";
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add a step</DialogTitle><DialogDescription>People with “{permissionLabel(need)}” can do this step.</DialogDescription></DialogHeader>
        <form className="grid gap-3" onSubmit={event => {
          event.preventDefault();
          if (!name.trim() || kind === "form" && !form) return;
          onAdd({ id: newStepId(), label: name.trim(), button, kind, need, on: true, own: true, ...(kind === "form" ? { formKey } : {}) });
          onClose();
        }}>
          <label className="grid gap-1 text-sm font-medium">Name<Input autoFocus maxLength={40} value={name} placeholder="For example, skin photo" onChange={event => setName(event.target.value)} /></label>
          <div className="grid gap-1.5">
            <p className="text-sm font-medium">What happens</p>
            <ToggleGroup variant="segmented" aria-label="What happens" sizing="fit" value={kind} onValueChange={setKind}>
              {OWN_KINDS.map(value => <ToggleGroupItem key={value} value={value}>{STEP_WORDS[value]}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
          {kind === "form" && (
            <label className="grid gap-1 text-sm font-medium">Which form
              <SelectField aria-label="Which form" value={formKey} onValueChange={setFormKey} options={live.map(item => ({ value: item.key, label: item.name }))} />
            </label>
          )}
          <Button type="submit" disabled={!name.trim()} className="justify-self-end">Add step</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
