import { v } from 'convex/values';
import type { QueryCtx } from '../_generated/server';
import { customerFeatureOn, customerMutation, customerQuery } from '../auth/model';
import { appointmentIntake, opensQuestion } from '../services/model';
import type { CustomerPermission } from '../shared/customerPermissions';
import { refuse } from '../shared/refuse';
import { formConfig, formQuestion, type FormQuestion } from '../shared/visitActivities';
import { pressureAllowed } from '../shared/massagePressure';
import { visitStarted } from '../shared/visitSteps';
import { HEALTH_CARD_FORMS, isSafetyQuestion, questionPrivacy, takesAnswer } from '../shared/visitAnswers';
import {
  ensureVisit, freezeFormVersion, gentleRuns, readForms, readFormVersion, requireCareRead, requireCustomerSubject, requireVisitSubject, requireVisitWrite,
  saveVisit, visitState, type CustomerSubject,
} from './model';
import { keepAnsweredChoices } from './private/care';
import { answerRows, answerViews } from './private/answerViews';
import { healthOpen } from './private/gate';
import { fromHealth, repeated } from './private/health';
import { answeredAgain, checkAnswers, checkSignature, keptAnswers, openFormWarnings, stepsAfterAnswer, writeFormWarnings } from './private/saveAnswers';
import { bookingOf, newestAnswer } from './private/visits';
import { answerOutcome, answers, language, seen, formWording } from './validators';

import { wordingShown } from './private/wording';
/**
 * Filled-in forms. The builder asks for any switch; the form's own `need` (`forms` or `healthAdd`) is
 * checked in the handler. Answers marked `care` or `health` leave out what the person may not see: the key
 * goes into `hidden`, never the value. Health answers are stored only while records are on and the customer
 * agrees; without that only "all clear" or "needs care" is kept.
 */

/**
 * For someone who may see health answers, a form that asks one answers only after visits/health:open today.
 * Judged by the form's current questions; answerViews leaves an earlier version's out until then.
 */
async function requireHealthRead(ctx: QueryCtx, { actor, customerIds }: CustomerSubject, formKey: string) {
  if (!customerFeatureOn('health') || !actor.permissions.includes('healthSee')) return;
  const form = (await readForms(ctx)).find(({ key }) => key === formKey);
  if (form?.questions.some(question => question.sensitivity === 'health')) await requireCareRead(ctx, actor, customerIds, 'health');
}

/** Whether a form's stored answers say anything to this person (mayReadAnswer); else not even that there are some. */
async function readsForm(ctx: QueryCtx, { actor: { permissions } }: CustomerSubject, formKey: string) {
  if ((['forms', 'care', 'healthSee'] as const).some(key => permissions.includes(key))) return true;
  const form = (await readForms(ctx)).find(({ key }) => key === formKey);
  return !!form && permissions.includes(form.need);
}

/** The form as this visit asks it: the version the visit began with, else the current one. */
async function visitForm(ctx: QueryCtx, pinnedVersion: number | undefined, formKey: string) {
  if (HEALTH_CARD_FORMS.includes(formKey)) refuse('health_card', 'Open this from the health card.');
  const form = (await readForms(ctx)).find(item => item.key === formKey);
  if (!form || form.archived && pinnedVersion === undefined) refuse('not_found', 'This form is no longer there.');
  const version = pinnedVersion ?? form.version;
  const asked = version === form.version ? form : await readFormVersion(ctx, formKey, version);
  if (!asked) refuse('not_found', 'This form is no longer there.');
  const questions: FormQuestion[] = asked.questions.map(question => ({ ...question, sensitivity: questionPrivacy(formKey, question, form.questions) }));
  return { form, version, name: asked.name, questions };
}

const booked = v.object({ label: v.string(), value: v.union(v.string(), v.number(), v.boolean()) });
const prepareResult = v.object({
  /** The visit's activity, e.g. the area a signature file belongs to. */
  area: v.string(),
  name: v.string(), version: v.number(), kind: formConfig.fields.kind, need: formConfig.fields.need,
  /** The newest answers to this form on this booking by this person (newestAnswer), null for none: a save names them (`seenAnswer`). */
  newest: v.union(v.null(), v.id('visitFormAnswers')),
  /** This person has the form's permission. */
  canFill: v.boolean(),
  questions: v.array(formQuestion),
  /** The visit's resort day. */
  date: v.string(),
  /** Its day and service, to send back with the answers (bookingOf). */
  booking: v.string(),
  customerId: v.union(v.null(), v.id('customers')), customerName: v.union(v.null(), v.string()),
  /** This form's open warnings, so the screen can say which one a No closes; only for people with `care`. */
  warnings: v.array(v.object({ questionKey: v.string(), text: v.string() })),
  /** False: health answers are not stored now (records off, or no consent). Null for someone who neither fills in this form nor works with health results. */
  keepsHealth: v.union(v.null(), v.boolean()),
  /** Call visits/health:open before visits/answers:last. */
  openHealth: v.boolean(),
  /** A doctor's rule says to go gently (shared/massagePressure). No reason. */
  gentle: v.boolean(),
  /** What was already answered when booking (shared/intakeRules), as far as this person may read it (opensQuestion). */
  booked: v.array(booked),
});

/** What FormFill shows for one form on one visit: for who may fill it in, and who reads or treats. */
export const prepare = customerQuery({
  permission: 'any',
  args: {
    visit: v.string(), formKey: v.string(),
    /** On a device in a customer's hands: who it was handed to. For anybody else it answers nothing. */
    handedTo: v.optional(v.id('customers')),
  },
  returns: prepareResult,
  handler: async (ctx, args) => {
    const subject = await requireVisitSubject(ctx, 'any', args.visit);
    const { actor, customer, customerIds, source, visit } = subject;
    if (args.handedTo && !customerIds.includes(args.handedTo)) refuse('other_customer', 'This visit is for somebody else now.');
    const can = (key: CustomerPermission) => actor.permissions.includes(key);
    const reads = can('care') || can('treat');
    // Before the form is looked up: whoever can fill in none isn't told which ones there are.
    if (!reads && !can('forms') && !can('healthAdd')) refuse('not_authorized', 'Not authorized');
    const { form, version, name, questions } = await visitForm(ctx, visit?.forms.find(pin => pin.formKey === args.formKey)?.version, args.formKey);
    const canFill = can(form.need);
    if (!canFill && !reads) refuse('not_authorized', 'Not authorized');
    // Also the version answered last time: its health answers are read only after they were opened.
    const previous = (await answerRows(ctx, customerIds, args.formKey, 1)).rows[0];
    const before = previous ? (await readFormVersion(ctx, args.formKey, previous.version))?.questions ?? [] : [];
    const hasHealth = [...questions, ...before].some(question => question.sensitivity === 'health' && takesAnswer(question));
    const keepsHealth = !!await healthOpen(ctx, customerIds);
    const gentle = await gentleRuns(ctx, customerIds, source.date);
    // A health answer's warning says nothing here without the agreement (CONTRACTS 7).
    const warnings = can('care')
      ? [...await openFormWarnings(ctx, customerIds, args.formKey)].filter(([, [warning]]) => keepsHealth || !fromHealth(warning))
        .map(([questionKey, [warning]]) => ({ questionKey, text: warning.text })) : [];
    const row = source.kind === 'appointment' && !form.staffOnly && reads
      ? await appointmentIntake(ctx, source.appointment) : null;
    const given = { ...row?.bookingAnswers, ...row?.beforeServiceAnswers };
    return {
      area: (await visitState(ctx, source)).activity.key,
      name, version, newest: await newestAnswer(ctx, subject, args.formKey), kind: form.kind, need: form.need, canFill, questions, date: source.date, booking: bookingOf(source),
      customerId: customer?._id ?? null, customerName: customer?.name ?? null, warnings,
      keepsHealth: canFill || can('healthSee') || can('healthAdd') ? keepsHealth : null,
      openHealth: hasHealth && customerFeatureOn('health') && can('healthSee'),
      gentle,
      booked: (row?.snapshot.fields ?? []).filter(opensQuestion(actor)).filter(field => field.audience.includes('desk') && Object.prototype.hasOwnProperty.call(given, field.key))
        .map(field => ({ label: field.label, value: given[field.key] })),
    };
  },
});

const answerView = v.object({
  id: v.id('visitFormAnswers'), formKey: v.string(), formName: v.string(), version: v.number(), questions: v.array(formQuestion),
  /** Null, like `at` and `by`, for someone without `forms`. */
  date: v.union(v.null(), v.string()), at: v.union(v.null(), v.number()), by: v.union(v.null(), v.string()), complete: v.boolean(), language,
  answers, hidden: v.array(v.string()), outcome: v.union(v.null(), answerOutcome),
  signed: v.boolean(),
  /** A signed form's own record. The signature needs `forms`; the words and signer need the form's permission or `care`. */
  signer: v.union(v.null(), v.string()), signatureFileId: v.union(v.null(), v.id('customerFiles')), wording: v.union(v.null(), formWording),
  replaces: v.union(v.null(), v.id('visitFormAnswers')),
});

/** `kept` false: health answers were not stored, only that they were asked (no consent, or records off). */
const saveResult = v.object({ answerId: v.id('visitFormAnswers'), kept: v.boolean(), visitRevision: v.number(), warningIds: v.array(v.id('customerWarnings')) });
export const save = customerMutation({
  permission: 'any',
  args: {
    visit: v.string(), seen, formKey: v.string(), version: v.number(), answers, language,
    signatureFileId: v.optional(v.id('customerFiles')),
    /** Question keys whose answer was filled in from an earlier day and not typed again. */
    carried: v.array(v.string()),
    /** Of those, the ones the person said today are still true; every carried safety answer has to be one. */
    confirmed: v.array(v.string()),
    /** What was typed after a Yes, by question key; becomes the warning's detail. */
    details: v.record(v.string(), v.string()),
    replaces: v.optional(v.id('visitFormAnswers')), operationKey: v.string(),
    /** The newest answers to this form the person saw (`prepare`), null for none. Newer ones are looked at first, and only a Yes of these stops being unread. */
    seenAnswer: v.optional(v.union(v.null(), v.id('visitFormAnswers'))),
    /** Filled in by the guest on a device handed to them: no staff saw what was answered before, so a Yes of it stays to be read. */
    handedOver: v.optional(v.boolean()),
    /** Not every question is answered: stored as not complete, so the form is still missing and asked next time. */
    partial: v.optional(v.boolean()),
  },
  returns: saveResult,
  handler: async (ctx, args) => {
    const subject = await requireVisitWrite(ctx, 'any', args);
    const { actor, customer, customerIds, source, visit: live } = subject;
    if (!customer) refuse('customer_needed', 'Link a customer to this visit first.');
    const person = { actor, customer, customerIds };
    if (!args.operationKey || args.operationKey.length > 100) refuse('invalid_answers', 'Open the form again.');
    const { form, version, name, questions } = await visitForm(ctx, live?.forms.find(pin => pin.formKey === args.formKey)?.version, args.formKey);
    if (!actor.permissions.includes(form.need)) refuse('not_allowed', 'Not authorized to fill in this form.');
    const repeat = await ctx.db.query('visitFormAnswers').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first();
    if (repeat) {
      const { row, dropped } = keptAnswers(questions, args, repeat.consentId !== undefined);
      repeated(repeat, customerIds, actor.email, {
        ...row, visitId: live?._id, formKey: args.formKey, version: args.version, language: args.language, signatureFileId: args.signatureFileId, replaces: args.replaces,
      });
      // Still to be read, whatever another visit made of the warning since.
      const unread = (live!.unread ?? []).filter(entry => entry.answerId === repeat._id);
      return { answerId: repeat._id, kept: !dropped, visitRevision: live!.revision, warningIds: unread.map(entry => entry.warningId) };
    }
    if (args.version !== version) refuse('form_changed', 'This form was changed. Open it again.');
    if (await newestAnswer(ctx, subject, form.key) !== (args.seenAnswer ?? null)) {
      refuse('answers_changed', 'Someone answered this form meanwhile. Check their answers, then save.');
    }
    checkAnswers(questions, args.answers, args.details, args.partial);
    const unconfirmed = questions.find(question => isSafetyQuestion(question) && args.carried.includes(question.key) && !args.confirmed.includes(question.key));
    if (unconfirmed) refuse('confirm_needed', 'Ask the safety questions again.', { question: unconfirmed.key });
    const pressure = questions.find(question => question.key === 'pressure' && question.choices?.includes('Gentle'));
    if (pressure && args.answers[pressure.key] !== undefined && !pressureAllowed(String(args.answers[pressure.key]), await gentleRuns(ctx, customerIds, source.date))) refuse('gentle_only', 'Gentle only today.');
    const signed = questions.some(question => question.type === 'signature');
    if (signed !== (args.signatureFileId !== undefined)) refuse('invalid_signature', signed ? 'Add the signature, then save.' : 'This form takes no signature.');
    if (args.signatureFileId) await checkSignature(ctx, person, args.signatureFileId, live?._id);

    const consent = await healthOpen(ctx, customerIds);
    const { row: stored, given, dropped, needsCare } = keptAnswers(questions, args, !!consent);

    // Answers are only ever added: the customer and the form's version are checked, not the visit's revision.
    const visit = await ensureVisit(ctx, source, actor.email, { customerId: args.seen.customerId, revision: 'only-adds' });
    await freezeFormVersion(ctx, { key: form.key, version, name, questions: version === form.version ? form.questions : questions }, actor.email);
    if (args.replaces) {
      const old = await ctx.db.get(args.replaces);
      if (!old || !customerIds.includes(old.customerId) || old.formKey !== form.key) refuse('invalid_answers', 'Open the form again.');
    }
    const wording = signed ? wordingShown(args.language, name, questions) : undefined;
    const answerId = await ctx.db.insert('visitFormAnswers', {
      customerId: customer._id, visitId: visit._id, formKey: form.key, version, date: visit.date, ...stored,
      language: args.language,
      ...(args.signatureFileId ? { signatureFileId: args.signatureFileId } : {}),
      ...(wording ? { wording } : {}),
      ...(consent && questions.some(question => question.sensitivity === 'health') ? { consentId: consent._id } : {}),
      ...(args.replaces ? { replaces: args.replaces } : {}),
      operationKey: args.operationKey, by: actor.email, at: Date.now(),
    });
    const warned = await writeFormWarnings(ctx, {
      subject: person, formKey: form.key, questions, answers: args.answers, details: args.details, answerId, operationKey: args.operationKey,
      keepsHealth: !!consent, needsCare, consentId: consent?._id,
    });
    // A choice the customer just made replaces what the map said before.
    await keepAnsweredChoices(ctx, { customerIds, visit, questions, answers: given, operationKey: args.operationKey, by: actor.email });
    const running = source.kind === 'appointment' && visitStarted(source.appointment.status);
    const { gone, late } = await answeredAgain(ctx, subject, { form, unread: visit.unread ?? [], warned, complete: stored.complete, answers: args.answers, seen: args.seenAnswer ?? null, handedOver: args.handedOver, health: !!consent });
    const unread = [...(visit.unread ?? []).filter(entry => !gone.has(entry)),
      ...warned.map(item => ({ formKey: form.key, answerId, ...item, ...(running && !late.has(item.questionKey) ? { whileRunning: true as const } : {}) }))];
    const saved = await saveVisit(ctx, visit, { operationKey: args.operationKey }, {
      unread: unread.length ? unread : undefined, ...(stored.complete ? { steps: await stepsAfterAnswer(ctx, visit, form.key, actor.email) } : {}),
    });
    return { answerId, kept: !dropped, visitRevision: saved.revision, warningIds: warned.map(item => item.warningId) };
  },
});

const lastResult = v.union(v.null(), answerView);
/** The latest answers to one form by this customer, to start from; with `answerId`, that very set of theirs. */
export const last = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers'), formKey: v.string(), answerId: v.optional(v.id('visitFormAnswers')) },
  returns: lastResult,
  handler: async (ctx, args) => {
    const subject = await requireCustomerSubject(ctx, 'any', args.customerId);
    await requireHealthRead(ctx, subject, args.formKey);
    if (!await readsForm(ctx, subject, args.formKey)) return null;
    const asked = args.answerId && await ctx.db.get(args.answerId);
    const rows = !args.answerId ? (await answerRows(ctx, subject.customerIds, args.formKey, 1)).rows
      : asked && asked.formKey === args.formKey && subject.customerIds.includes(asked.customerId) ? [asked] : [];
    return (await answerViews(ctx, subject, args.formKey, rows))[0] ?? null;
  },
});

const compareResult = v.object({ answers: v.array(answerView), more: v.boolean() });
/** The answers to one form over time, newest first. */
export const compare = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers'), formKey: v.string(), limit: v.number() },
  returns: compareResult,
  handler: async (ctx, args) => {
    const subject = await requireCustomerSubject(ctx, 'any', args.customerId);
    await requireHealthRead(ctx, subject, args.formKey);
    if (!await readsForm(ctx, subject, args.formKey)) return { answers: [], more: false };
    const limit = Math.min(50, Math.max(1, Math.floor(args.limit) || 1));
    const { rows, more } = await answerRows(ctx, subject.customerIds, args.formKey, limit);
    return { answers: await answerViews(ctx, subject, args.formKey, rows, { labelsOnlyWithAnswers: true }), more };
  },
});
