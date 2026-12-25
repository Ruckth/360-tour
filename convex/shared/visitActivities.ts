import { v, type Infer } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { customerPermission, type CustomerPermission } from './customerPermissions';

/**
 * Customer visit page: what an activity (massage, health check, stay, general) and a form are, and the
 * built-in ones. Pure. A built-in activity or form is only code until someone saves it in Settings
 * (visits/private/settings reads the saved row over it by `key`). After that, or once a visit has
 * used a form, the saved row and its question versions win, so changing a preset here never changes
 * what a customer already answered.
 *
 * Names and questions here are the English source. What a customer reads or signs is translated in
 * messages/ by form key and question key.
 */

// ---------------------------------------------------------------- activities

/** What a step does. The page reads `arrive`, `run`, `pay`, `key` and `register` from the record that owns them; the rest are the page's own. */
export const STEP_KINDS = ['tick', 'form', 'photo', 'note', 'body', 'arrive', 'run', 'pay', 'key', 'register'] as const;
export type StepKind = (typeof STEP_KINDS)[number];
/** Steps staff can skip, undo and tick on the page. Everything else follows the appointment, the stay, the register or the bill. */
export const OWN_STEP_KINDS: readonly StepKind[] = ['tick', 'form', 'photo', 'note', 'body'];

export const CARD_IDS = ['body', 'nums', 'cmp', 'lab', 'stay', 'hist', 'due', 'cross', 'prefs', 'pack', 'files', 'scan', 'plan'] as const;
export type VisitCardId = (typeof CARD_IDS)[number];
export const visitCardId = v.union(...CARD_IDS.map(id => v.literal(id)));

export const visitStep = v.object({
  /** Stays the same when the step is renamed or moved; a visit records its done steps by it. */
  id: v.string(),
  label: v.string(),
  /** The button that does it, e.g. "Start massage". */
  button: v.string(),
  kind: v.union(...STEP_KINDS.map(kind => v.literal(kind))),
  need: customerPermission,
  on: v.boolean(),
  /** For `form` steps: the form's key. */
  formKey: v.optional(v.string()),
  /** Only for these services; absent = every service of the activity. */
  onlyServiceIds: v.optional(v.array(v.id('services'))),
  /** Built-in steps only: services whose name has one of these words. Ignored once onlyServiceIds is set. */
  onlyWords: v.optional(v.array(v.string())),
  /** Added in Settings, so it may also be removed there. */
  own: v.optional(v.boolean()),
});
export type VisitStep = Infer<typeof visitStep>;

export const visitCard = v.object({
  id: visitCardId,
  on: v.boolean(),
  column: v.union(v.literal('main'), v.literal('side')),
  /** "Opens as": the first view of a card that has several. The card owns the names. */
  view: v.optional(v.string()),
});
export type VisitCard = Infer<typeof visitCard>;

/** Everything Settings can change about an activity. Cards and steps are shown in list order. */
export const activityFields = {
  name: v.string(),
  serviceIds: v.array(v.id('services')),
  /** When a customer gets this page: a booking today, a visit in the last 12 months, or always. */
  show: v.union(v.literal('today'), v.literal('year'), v.literal('always')),
  layout: v.union(v.literal('wide'), v.literal('even'), v.literal('one')),
  hideEmpty: v.boolean(),
  /** Fill in the step on the page; off opens it in the side panel. */
  inPage: v.boolean(),
  /** Stop once before starting when a form is missing (D1). A form's own "Must answer" stops either way. */
  gate: v.boolean(),
  /** May start while a doctor's hold runs, e.g. the check that lifts it. See startsDuringHold for what else that takes. */
  allowedDuringHold: v.boolean(),
  quickNotes: v.array(v.string()),
  steps: v.array(visitStep),
  cards: v.array(visitCard),
  order: v.number(),
};
export const activityConfig = v.object({ key: v.string(), ...activityFields, archived: v.boolean(), revision: v.number(), saved: v.boolean() });
/** `revision` 0 and `saved` false = still the built-in one. */
export type ActivityConfig = Infer<typeof activityConfig>;

/** A service in no activity opens this one. */
export const GENERAL_ACTIVITY = 'general';
export const STAY_ACTIVITY = 'stay';

/** The permission a card needs; null = anyone on the page, and the card itself hides what they may not see. */
export const VISIT_CARDS: Record<VisitCardId, { label: string; column: VisitCard['column']; need: CustomerPermission | null }> = {
  body: { label: 'Body map', column: 'main', need: 'treat' },
  nums: { label: 'Numbers over time', column: 'main', need: 'healthSee' },
  cmp: { label: 'Compare photos', column: 'main', need: 'photoSee' },
  lab: { label: 'Blood test', column: 'side', need: 'healthSee' },
  stay: { label: 'Stay details', column: 'main', need: null },
  hist: { label: 'Last visits', column: 'main', need: 'care' },
  due: { label: 'Balance', column: 'main', need: 'money' },
  cross: { label: 'From the health check', column: 'side', need: 'care' },
  prefs: { label: 'Pressure and scent', column: 'side', need: 'treat' },
  pack: { label: 'Sessions left', column: 'side', need: null },
  files: { label: 'Photos and forms', column: 'side', need: null },
  scan: { label: 'Muscle by body part', column: 'main', need: 'healthSee' },
  plan: { label: 'Doctor’s plan', column: 'side', need: 'healthSee' },
};

function cards(...on: VisitCardId[]): VisitCard[] {
  return [...on, ...CARD_IDS.filter(id => !on.includes(id))].map(id => ({ id, on: on.includes(id), column: VISIT_CARDS[id].column }));
}
function step(id: string, label: string, kind: StepKind, need: CustomerPermission, button: string, more: Partial<VisitStep> = {}): VisitStep {
  return { id, label, button, kind, need, on: true, ...more };
}

const FULL_CHECK = ['health check', 'check-up', 'checkup'];
/** Which services a built-in activity opens for until its own list is saved: a word in the service's name. */
const PRESET_WORDS: Record<string, readonly string[]> = { massage: ['massage', 'aroma'], health: [...FULL_CHECK, 'body scan'] };

type Preset = Omit<ActivityConfig, 'serviceIds' | 'archived' | 'revision' | 'saved' | 'order' | 'layout' | 'hideEmpty' | 'inPage' | 'gate' | 'allowedDuringHold'>;
const PRESETS: readonly Preset[] = [
  {
    key: 'massage', name: 'Massage', show: 'year',
    quickNotes: ['Lower back tight', 'Left shoulder tight', 'Neck tight', 'Liked slow stretching', 'Keep talk low', 'Skipped right knee'],
    steps: [
      step('arrive', 'Arrived', 'arrive', 'book', 'Mark arrived'),
      step('body', 'Body map', 'body', 'treat', 'Save map'),
      step('run', 'Massage', 'run', 'treat', 'Start massage'),
      step('note', 'Note', 'note', 'note', 'Add note'),
      step('pay', 'Checkout', 'pay', 'money', 'Open checkout'),
    ],
    cards: cards('body', 'hist', 'cross', 'prefs', 'pack', 'files'),
  },
  {
    key: 'health', name: 'Health check', show: 'year',
    quickNotes: ['Felt dizzy', 'Drank water', 'Hard to find a vein', 'Asked about diet'],
    steps: [
      step('questions', 'Questions', 'form', 'healthAdd', 'Ask health questions', { formKey: 'healthq' }),
      step('vitals', 'Vital signs', 'form', 'healthAdd', 'Add vital signs', { formKey: 'vitals', onlyWords: FULL_CHECK }),
      step('scan', 'Body scan', 'form', 'healthAdd', 'Add body scan', { formKey: 'bodyscan' }),
      step('blood', 'Blood test', 'form', 'forms', 'Sign blood test consent', { formKey: 'bloodc', onlyWords: FULL_CHECK }),
      step('review', 'Doctor', 'form', 'healthAdd', 'Write doctor review', { formKey: 'review', onlyWords: FULL_CHECK }),
      step('pay', 'Checkout', 'pay', 'money', 'Open checkout'),
    ],
    cards: cards('nums', 'cmp', 'scan', 'plan', 'files', 'lab'),
  },
  {
    // The preview's passport photo is not here: no picture of an ID is stored (D7). Registration opens the existing register.
    key: STAY_ACTIVITY, name: 'Stay', show: 'year',
    quickNotes: ['Wants late breakfast', 'Asked for extra towels', 'Late checkout', 'Celebrating', 'Quiet guest'],
    steps: [
      step('car', 'Airport car', 'tick', 'book', 'Confirm airport car'),
      step('register', 'Registration', 'register', 'ids', 'Open registration'),
      step('bal', 'Balance', 'pay', 'money', 'Collect balance'),
      step('key', 'Key', 'key', 'book', 'Hand over key'),
      step('note', 'Note', 'note', 'note', 'Add note'),
    ],
    // What is owed comes first: on a phone its button is then on screen without scrolling.
    cards: cards('due', 'stay', 'files'),
  },
  {
    key: GENERAL_ACTIVITY, name: 'General', show: 'today',
    quickNotes: ['Happy with the visit', 'Wants the same person again', 'Come back in a month'],
    steps: [
      step('arrive', 'Arrived', 'arrive', 'book', 'Mark arrived'),
      step('run', 'Treatment', 'run', 'treat', 'Start'),
      step('note', 'Note', 'note', 'note', 'Add note'),
      step('pay', 'Checkout', 'pay', 'money', 'Open checkout'),
    ],
    cards: cards('hist', 'pack', 'files'),
  },
];
export const PRESET_ACTIVITIES: readonly ActivityConfig[] = PRESETS.map((preset, order) => ({
  ...preset, serviceIds: [], allowedDuringHold: false, layout: 'wide', hideEmpty: true, inPage: true, gate: true, order, archived: false, revision: 0, saved: false,
}));

type ServiceRef = { _id: Id<'services'>; name: string };
const hasWord = (name: string, words: readonly string[]) => words.some(word => name.toLowerCase().includes(word));

/** Whether a built-in activity opens for this service until it is saved. Settings fills the first saved list with these. */
export function presetOpensFor(key: string, service: Pick<ServiceRef, 'name'>): boolean {
  return hasWord(service.name, PRESET_WORDS[key] ?? []);
}

/** The activity a booked service opens: a saved list first, then a built-in activity's words, else General. */
export function activityForService(activities: readonly ActivityConfig[], service: ServiceRef | null): ActivityConfig {
  const live = activities.filter(activity => !activity.archived);
  const found = service && (live.find(activity => activity.serviceIds.includes(service._id))
    ?? live.find(activity => !activity.saved && presetOpensFor(activity.key, service)));
  return found || activityByKey(activities, GENERAL_ACTIVITY);
}

/**
 * Whether a doctor's hold leaves this start open. Only when someone said so in Settings: each saved
 * activity that lists the service allows it, the visit's own among them, and nothing was added to the
 * booking. A service matched by its name never counts.
 */
export function startsDuringHold(activities: readonly ActivityConfig[], activityKey: string, serviceId: Id<'services'>, hasAddOns: boolean): boolean {
  const listed = activities.filter(activity => activity.saved && !activity.archived && activity.serviceIds.includes(serviceId));
  return !hasAddOns && listed.some(activity => activity.key === activityKey) && listed.every(activity => activity.allowedDuringHold);
}

/** By key, archived ones too (an old visit keeps its page). Unknown keys get General. */
export function activityByKey(activities: readonly ActivityConfig[], key: string): ActivityConfig {
  return activities.find(activity => activity.key === key)
    ?? activities.find(activity => activity.key === GENERAL_ACTIVITY)
    ?? PRESET_ACTIVITIES[PRESET_ACTIVITIES.length - 1];
}

/** The steps this visit has: switched on, and meant for the booked service. A stay has no service. */
export function stepsFor(activity: Pick<ActivityConfig, 'steps'>, service: ServiceRef | null): VisitStep[] {
  return activity.steps.filter(item => item.on && (!service
    || (item.onlyServiceIds ? item.onlyServiceIds.includes(service._id) : !item.onlyWords || hasWord(service.name, item.onlyWords))));
}

// ---------------------------------------------------------------- forms

/** Who may read an answer: anyone who may open the form, only `care`, or only with health records on, consent and `healthSee`. */
export const SENSITIVITIES = ['plain', 'care', 'health'] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];
export const sensitivity = v.union(v.literal('plain'), v.literal('care'), v.literal('health'));
/** The more private of two; Settings may only move a built-in question this way. */
export const morePrivate = (a: Sensitivity, b: Sensitivity): Sensitivity => SENSITIVITIES[Math.max(SENSITIVITIES.indexOf(a), SENSITIVITIES.indexOf(b))];

export const formQuestion = v.object({
  key: v.string(),
  label: v.string(),
  type: v.union(v.literal('yesNo'), v.literal('choice'), v.literal('number'), v.literal('line'), v.literal('text'), v.literal('info'), v.literal('signature')),
  sensitivity,
  choices: v.optional(v.array(v.string())),
  unit: v.optional(v.string()),
  /** Limits that stop typing mistakes, not a medical range. */
  min: v.optional(v.number()),
  max: v.optional(v.number()),
  hint: v.optional(v.string()),
  /** A Yes becomes a warning with this text (D3). */
  warning: v.optional(v.string()),
});
export type FormQuestion = Infer<typeof formQuestion>;

export const formFields = {
  name: v.string(),
  /** `numbers` and `scan` feed the charts, so their questions are fixed. */
  kind: v.union(v.literal('questions'), v.literal('consent'), v.literal('numbers'), v.literal('scan')),
  /** When it is due again. `never`: only as a step, or when staff open it. */
  again: v.union(v.literal('visit'), v.literal('year'), v.literal('once'), v.literal('never')),
  /** Who may fill it in. */
  need: v.union(v.literal('forms'), v.literal('healthAdd')),
  /** Staff fill it in; it is never handed to the customer. */
  staffOnly: v.boolean(),
  /** Missing = the visit can't start (D1). */
  mustAnswer: v.boolean(),
  activityKeys: v.array(v.string()),
  order: v.number(),
};
export const formConfig = v.object({
  key: v.string(), ...formFields, archived: v.boolean(), revision: v.number(), saved: v.boolean(),
  /** The questions' version; answers keep the one they were given on. */
  version: v.number(),
  questions: v.array(formQuestion),
  /** Questions can't be edited: they feed the charts or the doctor's plan. */
  locked: v.boolean(),
});
export type FormConfig = Infer<typeof formConfig>;

/** An answer to a question: text, a number, or yes/no. A signature is a file, never a value here. */
export const answerValue = v.union(v.string(), v.number(), v.boolean());

const yesNo = (key: string, label: string, warning: string): FormQuestion => ({ key, label, type: 'yesNo', sensitivity: 'health', warning });
const choice = (key: string, label: string, choices: string[], privacy: Sensitivity): FormQuestion => ({ key, label, type: 'choice', sensitivity: privacy, choices });
const number = (key: string, label: string, unit: string, min: number, max: number): FormQuestion => ({ key, label, type: 'number', sensitivity: 'health', unit, min, max });
const consent = (text: string, privacy: Sensitivity): FormQuestion[] => [
  { key: 'text', label: text, type: 'info', sensitivity: privacy },
  { key: 'sign', label: 'Signature', type: 'signature', sensitivity: privacy },
];

type FormPreset = Pick<FormConfig, 'key' | 'name' | 'kind' | 'again' | 'need' | 'activityKeys' | 'questions'> & Partial<Pick<FormConfig, 'staffOnly' | 'locked'>>;
const FORM_PRESETS: readonly FormPreset[] = [
  {
    key: 'massageq', name: 'Before massage', kind: 'questions', again: 'visit', need: 'forms', activityKeys: ['massage'], questions: [
      choice('pressure', 'Pressure', ['Gentle', 'Medium', 'Firm'], 'plain'),
      choice('scent', 'Scent', ['Unscented', 'Lemongrass', 'Coconut'], 'plain'),
      yesNo('new', 'Any new pain or injury?', 'New pain or injury'),
      yesNo('care', 'Any surgery or pregnancy we should know about?', 'Surgery or pregnancy'),
    ],
  },
  {
    key: 'massagec', name: 'Massage consent', kind: 'consent', again: 'year', need: 'forms', activityKeys: ['massage'],
    questions: consent('I have told the team about my allergies, injuries and health conditions. I can ask to stop or change pressure at any time.', 'plain'),
  },
  {
    key: 'healthq', name: 'Health questions', kind: 'questions', again: 'never', need: 'healthAdd', activityKeys: ['health'], questions: [
      yesNo('med', 'Any new medicine since last time?', 'New medicine'),
      yesNo('chest', 'Chest pain or short of breath in the last month?', 'Chest pain or short of breath'),
      yesNo('surg', 'Any surgery in the last 6 months?', 'Surgery in the last 6 months'),
      choice('fast', 'Last meal', ['Before 22:00', 'After 22:00', 'This morning'], 'health'),
    ],
  },
  {
    key: 'vitals', name: 'Vital signs', kind: 'numbers', again: 'never', need: 'healthAdd', staffOnly: true, locked: true, activityKeys: ['health'], questions: [
      number('sys', 'Blood pressure, upper', 'mmHg', 60, 260), number('dia', 'Blood pressure, lower', 'mmHg', 30, 160),
      number('pulse', 'Pulse', 'bpm', 30, 220), number('temp', 'Temperature', '°C', 33, 43),
    ],
  },
  {
    key: 'bodyscan', name: 'Body scan', kind: 'scan', again: 'never', need: 'healthAdd', staffOnly: true, locked: true, activityKeys: ['health'], questions: [
      number('weight', 'Weight', 'kg', 25, 300), number('fat', 'Body fat', '%', 3, 70), number('muscle', 'Muscle', 'kg', 8, 80), number('visc', 'Belly fat level', '', 1, 60),
      number('ra', 'Right arm muscle', 'kg', 0.5, 12), number('la', 'Left arm muscle', 'kg', 0.5, 12), number('tr', 'Trunk muscle', 'kg', 5, 60),
      number('rl', 'Right leg muscle', 'kg', 2, 25), number('ll', 'Left leg muscle', 'kg', 2, 25),
    ],
  },
  {
    key: 'bloodc', name: 'Blood test consent', kind: 'consent', again: 'never', need: 'forms', activityKeys: ['health'],
    questions: consent('I agree to a blood sample for the tests on my check-up plan. The team explained why, and I can say no at any time.', 'care'),
  },
  {
    key: 'review', name: 'Doctor review', kind: 'questions', again: 'never', need: 'healthAdd', staffOnly: true, locked: true, activityKeys: ['health'], questions: [
      { key: 'sum', label: 'Summary for the customer', type: 'text', sensitivity: 'health', hint: 'Short and simple. The customer will read this.' },
      choice('next', 'Next check', ['1 month', '3 months', '6 months', '1 year'], 'health'),
      choice('th', 'Pressure for massage', ['Any pressure', 'Gentle only', 'No massage yet'], 'health'),
    ],
  },
];
/** Built-in forms, all at version 1. The preview's registration form is not here: the existing guest register keeps it. */
export const PRESET_FORMS: readonly FormConfig[] = FORM_PRESETS.map((preset, order) => ({
  staffOnly: false, locked: false, ...preset, mustAnswer: false, order, archived: false, revision: 0, saved: false, version: 1,
}));
