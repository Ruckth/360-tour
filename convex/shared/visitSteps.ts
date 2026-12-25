import type { CustomerPermission } from './customerPermissions';
import { addDays } from './dates';
import { OWN_STEP_KINDS, type FormConfig, type VisitStep } from './visitActivities';

/**
 * Customer visit page: which step is now, whose turn it is, and what is missing before a start. Pure.
 * One truth: arrived, started, finished, paid, key and registration come from the records that own
 * them (`VisitFacts`). Only the page's own steps (OWN_STEP_KINDS) are recorded on the visit.
 */

export type VisitStatus = 'booked' | 'arrived' | 'in_service' | 'completed' | 'cancelled' | 'no_show';
export type VisitFacts = {
  /** The appointment's status. For a stay: booked, or arrived once checked in. */
  status: VisitStatus;
  /** Nothing left to pay on the appointment or stay. */
  paid: boolean;
  /** The guest register says every guest is registered (or none is needed). */
  registered: boolean;
  /** The stay is checked in or out. */
  keyGiven: boolean;
};
export type StepRecord = { id: string; state: 'done' | 'skipped' };

/** `missed`: one of the page's own steps before the treatment, not done when it started. It never becomes the current step again. */
export type StepState = 'done' | 'skipped' | 'missed' | 'running' | 'open';

const order: Record<VisitStatus, number> = { booked: 0, arrived: 1, in_service: 2, completed: 3, cancelled: -1, no_show: -1 };
export const visitClosed = (status: VisitStatus) => order[status] < 0;
export const visitStarted = (status: VisitStatus) => order[status] >= 2;
export const isOwnStep = (step: Pick<VisitStep, 'kind'>) => OWN_STEP_KINDS.includes(step.kind);

/** Each step with its state, in the order of the page. `steps` comes from stepsFor. */
export function stepStates(steps: readonly VisitStep[], facts: VisitFacts, recorded: readonly StepRecord[]): { step: VisitStep; state: StepState }[] {
  const run = steps.findIndex(step => step.kind === 'run');
  const byId = new Map(recorded.map(record => [record.id, record.state]));
  return steps.map((step, index) => {
    const done = (value: boolean): StepState => value ? 'done' : 'open';
    switch (step.kind) {
      case 'arrive': return { step, state: done(order[facts.status] >= 1) };
      case 'run': return { step, state: facts.status === 'in_service' ? 'running' : done(facts.status === 'completed') };
      case 'pay': return { step, state: done(facts.paid) };
      case 'key': return { step, state: done(facts.keyGiven) };
      case 'register': return { step, state: done(facts.registered) };
      default: return { step, state: byId.get(step.id) ?? (index < run && visitStarted(facts.status) ? 'missed' : 'open') };
    }
  });
}

/** The step to do now: a running treatment first, else the first one still open. None on a cancelled visit or after the last step. */
export function currentStep(steps: readonly VisitStep[], facts: VisitFacts, recorded: readonly StepRecord[]): VisitStep | null {
  if (visitClosed(facts.status)) return null;
  const states = stepStates(steps, facts, recorded);
  return (states.find(({ state }) => state === 'running') ?? states.find(({ state }) => state === 'open'))?.step ?? null;
}

/** "My turn": this person may do the step that is now. A doctor's hold keeps a treatment from starting. */
export function isMyTurn(step: VisitStep | null, permissions: readonly CustomerPermission[], held = false): boolean {
  return step !== null && permissions.includes(step.need) && !(held && step.kind === 'run');
}

/** An answer to one form, whichever version it was given on. `date` is its resort day; `thisVisit`: given on the visit in question. */
export type LastAnswer = { formKey: string; date: string; complete: boolean; thisVisit: boolean };

/** Whether a form must be filled in again for this visit. An incomplete answer never counts. "Every visit" also means a second one the same day. */
export function formDue(form: Pick<FormConfig, 'key' | 'again'>, last: LastAnswer | undefined, date: string): boolean {
  if (form.again === 'never') return false;
  if (!last?.complete) return true;
  return form.again === 'visit' ? !last.thisVisit : form.again === 'year' ? last.date < addDays(date, -365) : false;
}

/** Asked anew on each visit: also a "Must answer" form that is never due by itself (a step of its own). For these the visit's own answer counts, not the latest. */
export const askedEachVisit = (form: Pick<FormConfig, 'again' | 'mustAnswer'>) => form.again === 'visit' || form.mustAnswer && form.again === 'never';

/** The forms an activity asks, in their order. */
export function activityForms<T extends Pick<FormConfig, 'activityKeys' | 'archived' | 'order'>>(forms: readonly T[], activityKey: string): T[] {
  return forms.filter(form => !form.archived && form.activityKeys.includes(activityKey)).sort((a, b) => a.order - b.order);
}

export type MissingForm = { key: string; name: string; mustAnswer: boolean };

/**
 * The customer's forms missing before a visit starts. Give the visit's own answer for each form
 * askedEachVisit, else the customer's latest. Forms staff fill in are steps, not safety questions.
 */
export function missingBeforeStart(forms: readonly FormConfig[], activityKey: string, answers: readonly LastAnswer[], date: string): MissingForm[] {
  return activityForms(forms, activityKey)
    .filter(form => !form.staffOnly && formDue(askedEachVisit(form) ? { key: form.key, again: 'visit' } : form,
      answers.find(answer => answer.formKey === form.key), date))
    .map(({ key, name, mustAnswer }) => ({ key, name, mustAnswer }));
}

/** A warning's rule on a day: open, begun and not run out. */
export function warningActive(warning: { open: boolean; from: string; until?: string }, date: string): boolean {
  return warning.open && warning.from <= date && (warning.until === undefined || date <= warning.until);
}
