import type { QueryCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';
import {
  GENERAL_ACTIVITY, morePrivate, PRESET_ACTIVITIES, PRESET_FORMS, STAY_ACTIVITY, CARD_IDS,
  type ActivityConfig, type FormConfig, type FormQuestion, type VisitStep,
} from '../../shared/visitActivities';
import { builtInQuestion, takesAnswer } from '../../shared/visitAnswers';
import { readActivities, readForms, SETTINGS_LIMIT } from './settings';

/** The checks behind Settings › Activities and Forms. A refusal says what to fix. */

export type ActivityInput = Omit<ActivityConfig, 'key' | 'archived' | 'revision' | 'saved'>;
export type FormInput = Pick<FormConfig, 'name' | 'kind' | 'again' | 'need' | 'staffOnly' | 'mustAnswer' | 'activityKeys' | 'order'>;

const TEXT_LIMIT = 2000;
const no = (message: string): never => refuse('invalid_settings', message);

export function newSettingsKey(prefix: 'act' | 'form'): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function text(value: string, max: number, label: string): string {
  const clean = value.trim();
  if (!clean || clean.length > max) no(`${label}: use 1 to ${max} characters.`);
  return clean;
}

const distinct = (values: readonly string[]) => new Set(values).size === values.length;
const fixedActivity = (key: string) => key === GENERAL_ACTIVITY || key === STAY_ACTIVITY;
export const builtInActivity = (key: string) => PRESET_ACTIVITIES.some(activity => activity.key === key);
export const builtInForm = (key: string) => PRESET_FORMS.some(form => form.key === key);

/** The part of one activity's services that another saved activity already lists. */
export function serviceClash(all: readonly ActivityConfig[], key: string | null, serviceIds: readonly string[]) {
  return all.find(other => other.saved && !other.archived && other.key !== key && other.serviceIds.some(id => serviceIds.includes(id)));
}

const OWN_KINDS = ['tick', 'form', 'photo', 'note'] as const;
const OWN_NEED = { tick: 'book', photo: 'photoAdd', note: 'note' } as const;

/**
 * Built-in steps keep what they do and who may do them; they can be moved, renamed, switched off or kept
 * to some services. Steps added here are `tick`, `form`, `photo` or `note`, and their permission follows.
 */
function cleanSteps(steps: readonly VisitStep[], before: readonly VisitStep[], forms: readonly FormConfig[], serviceIds: readonly string[]): VisitStep[] {
  if (steps.length > 20) no('Use no more than 20 steps.');
  if (!distinct(steps.map(step => step.id))) no('Two steps have the same id. Reload and try again.');
  const known = new Map(before.map(step => [step.id, step]));
  if (before.some(step => !step.own && !steps.some(item => item.id === step.id))) no('Built-in steps can be switched off, not removed.');
  return steps.map(step => {
    const old = known.get(step.id);
    const own = old ? !!old.own : true;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(step.id)) no('A step has a broken id. Reload and try again.');
    const label = text(step.label, 40, 'Step name');
    const onlyServiceIds = step.onlyServiceIds?.filter(id => serviceIds.includes(id));
    const only = onlyServiceIds?.length && onlyServiceIds.length < serviceIds.length ? { onlyServiceIds } : {};
    // A built-in step limited by words ("full check") keeps them until someone picks services for it.
    const words = !step.onlyServiceIds && old?.onlyWords ? { onlyWords: old.onlyWords } : {};
    if (!own) {
      const { onlyServiceIds: _drop, onlyWords: _words, ...kept } = old!;
      void _drop; void _words;
      return { ...kept, label, button: text(step.button, 40, 'Button'), on: step.on, ...only, ...words };
    }
    const kind = OWN_KINDS.find(value => value === step.kind) ?? no('This kind of step can\'t be added.');
    if (kind === 'form') {
      const form = forms.find(item => item.key === step.formKey && (!item.archived || old?.formKey === item.key));
      if (!form) return no(`Choose a form for “${label}”.`);
      return { id: step.id, label, button: text(step.button, 40, 'Button'), kind, need: form.need, on: step.on, formKey: form.key, own: true, ...only };
    }
    return { id: step.id, label, button: text(step.button, 40, 'Button'), kind, need: OWN_NEED[kind], on: step.on, own: true, ...only };
  });
}

/** The activity to store. `key` null makes a new one, built from General's steps. */
export async function checkActivity(ctx: QueryCtx, key: string | null, input: ActivityInput) {
  const all = await readActivities(ctx);
  const current = key === null ? null : all.find(activity => activity.key === key) ?? refuse('not_found', 'This activity is no longer there.');
  if (current?.archived) no('Bring this activity back before changing it.');
  if (current === null && all.length >= SETTINGS_LIMIT) no('There are too many activities. Remove one first.');
  const name = text(input.name, 40, 'Name');
  if (all.some(other => other.key !== key && !other.archived && other.name.toLowerCase() === name.toLowerCase())) no(`There is already an activity called “${name}”.`);
  const serviceIds = input.serviceIds;
  if (serviceIds.length > 100 || !distinct(serviceIds)) no('Choose each service once, at most 100.');
  if (serviceIds.length && key !== null && fixedActivity(key)) no('This activity doesn\'t open from services.');
  for (const id of serviceIds) if (!await ctx.db.get(id)) no('A chosen service is no longer there. Reload and try again.');
  const clash = serviceClash(all, key, serviceIds);
  if (clash) {
    const service = await ctx.db.get(serviceIds.find(id => clash.serviceIds.includes(id))!);
    no(`${service?.name ?? 'A service'} is already in “${clash.name}”. A service can be in one activity only.`);
  }
  if (input.cards.length !== CARD_IDS.length || !distinct(input.cards.map(card => card.id))) no('Every card must be listed once. Reload and try again.');
  const quickNotes = input.quickNotes.map(note => note.trim()).filter(Boolean);
  if (quickNotes.length > 20 || quickNotes.some(note => note.length > 60) || !distinct(quickNotes)) no('Quick notes: at most 20 different lines of 60 characters.');
  const before = current?.steps ?? PRESET_ACTIVITIES.find(activity => activity.key === GENERAL_ACTIVITY)!.steps;
  const steps = cleanSteps(input.steps, before, await readForms(ctx), serviceIds);
  return {
    ...input, name, serviceIds, quickNotes, steps,
    order: current ? current.order : Math.max(0, ...all.map(activity => activity.order)) + 1,
    cards: input.cards.map(({ view, ...card }) => ({ ...card, ...(view ? { view: view.slice(0, 40) } : {}) })),
  };
}

/** Versions of one form looked at for questions that were once health ones. */
const VERSION_ROWS = 50;

/** Keys that asked about health in any version: they stay health, so old answers and consent keep meaning the same. */
async function healthKeys(ctx: QueryCtx, formKey: string) {
  const versions = await ctx.db.query('visitFormVersions').withIndex('by_formKey_and_version', q => q.eq('formKey', formKey)).order('desc').take(VERSION_ROWS);
  return new Set(versions.flatMap(version => version.questions.filter(question => question.sensitivity === 'health').map(question => question.key)));
}

function cleanQuestion(formKey: string | null, question: FormQuestion, before: FormQuestion | undefined, wasHealth: boolean): FormQuestion {
  const { key, type } = question;
  if (!/^[a-z][A-Za-z0-9_]{0,39}$/.test(key) || key === 'constructor' || key === 'prototype') no('A question has a broken key. Reload and try again.');
  const label = text(question.label, type === 'info' ? TEXT_LIMIT : 300, type === 'info' ? 'Text to read' : 'Question');
  const builtIn = formKey ? builtInQuestion(formKey, key) : undefined;
  const hint = question.hint ?? before?.hint;
  const result: FormQuestion = { key, label, type, sensitivity: wasHealth ? 'health' : morePrivate(question.sensitivity, builtIn?.sensitivity ?? 'plain'), ...(hint ? { hint } : {}) };
  if (type === 'choice') {
    const choices = (question.choices ?? []).map(choice => choice.trim()).filter(Boolean);
    if (choices.length < 2 || choices.length > 12 || !distinct(choices) || choices.some(choice => choice.length > 60)) no(`“${label}”: write 2 to 12 different choices.`);
    result.choices = choices;
  }
  if (type === 'number') {
    const { min, max, unit } = question;
    if (min !== undefined && max !== undefined && !(min < max)) no(`“${label}”: the lowest number must be below the highest.`);
    if (min !== undefined) result.min = min;
    if (max !== undefined) result.max = max;
    if (unit?.trim()) result.unit = unit.trim().slice(0, 12);
  }
  if (type === 'yesNo' && question.warning?.trim()) result.warning = text(question.warning, 100, 'Warning');
  return result;
}

/** The form and questions to store. `key` null makes a new one; charts and the doctor's plan keep their questions. */
export async function checkForm(ctx: QueryCtx, key: string | null, input: FormInput, questions: readonly FormQuestion[]) {
  const all = await readForms(ctx);
  const current = key === null ? null : all.find(form => form.key === key) ?? refuse('not_found', 'This form is no longer there.');
  if (current?.archived) no('Bring this form back before changing it.');
  if (current === null && all.length >= SETTINGS_LIMIT) no('There are too many forms. Remove one first.');
  const name = text(input.name, 60, 'Name');
  if (all.some(other => other.key !== key && !other.archived && other.name.toLowerCase() === name.toLowerCase())) no(`There is already a form called “${name}”.`);
  const activities = await readActivities(ctx);
  const activityKeys = [...new Set(input.activityKeys)];
  if (activityKeys.some(item => !activities.some(activity => activity.key === item))) no('A chosen activity is no longer there. Reload and try again.');
  const locked = current?.locked ?? false;
  if (questions.length > 40) no('Use no more than 40 questions.');
  let cleaned: FormQuestion[];
  if (locked) cleaned = current!.questions;
  else {
    if (!distinct(questions.map(question => question.key))) no('Two questions have the same key. Reload and try again.');
    const health = key === null ? new Set<string>() : await healthKeys(ctx, key);
    cleaned = questions.map(question => {
      const before = current?.questions.find(item => item.key === question.key);
      return cleanQuestion(key, question, before, health.has(question.key) || before?.sensitivity === 'health');
    });
    if (cleaned.filter(question => question.type === 'signature').length > 1) no('A form has one signature.');
    if (!cleaned.some(question => takesAnswer(question) || question.type === 'signature')) no('Add a question or a signature.');
  }
  // `numbers` and `scan` feed the charts: a new form is never one, and none changes its kind.
  const kind = current && (current.kind === 'numbers' || current.kind === 'scan') ? current.kind
    : cleaned.some(question => question.type === 'signature') ? 'consent' as const : 'questions' as const;
  const staffOnly = current?.staffOnly ?? false;
  if (staffOnly && cleaned.some(question => question.type === 'signature')) no('Only staff see this form, so it can\'t ask for a signature.');
  return {
    fields: {
      name, kind, staffOnly, activityKeys, again: staffOnly ? current!.again : input.again,
      need: locked ? current!.need : input.need,
      // Forms staff fill in are steps, never something that stops a start.
      mustAnswer: !staffOnly && input.mustAnswer,
      order: current ? current.order : Math.max(0, ...all.map(form => form.order)) + 1,
    },
    questions: cleaned,
    current,
  };
}

export const activityRow = (ctx: QueryCtx, key: string) => ctx.db.query('visitActivities').withIndex('by_key', q => q.eq('key', key)).unique();
export const formRow = (ctx: QueryCtx, key: string) => ctx.db.query('visitForms').withIndex('by_key', q => q.eq('key', key)).unique();
