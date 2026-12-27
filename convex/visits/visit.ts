import { v, type Infer } from 'convex/values';
import { customerMutation, customerQuery } from '../auth/model';
import { customerPermission } from '../shared/customerPermissions';
import { intakeAnswersValidator } from '../shared/intakeRules';
import { refuse } from '../shared/refuse';
import { requireCustomerSubject } from './model';
import { requireVisitSubject } from './private/visits';
import { listPastBookings, listPastForms } from './private/pastForms';
import { customerPage, missingForm, openResult, unlinkedPage } from './private/visitView';
import { changeStep, confirmRead as readWhileRunning, moveVisit, startVisit } from './private/visitWrites';
import { seen } from './validators';

/**
 * The visit page. Part G1 owns this file. Status changes go only through changeAppointmentStatus
 * (services/model) with `gate: await visitGate(ctx, appointment, to, accepted)`, then recordStart. Every write
 * takes requireVisitWrite, then answers a retry first: `isRepeat(visit, await operationOf(...))` gives back what is saved.
 */

/**
 * The page of one visit, or of one customer (then `visits` lists their activities and `visit` is the one to
 * open first). Give one of the two, or both: the customer's page showing that visit, when it is theirs.
 * Works without a linked customer and before anything is saved.
 */
export const open = customerQuery({
  permission: 'any',
  args: { visit: v.optional(v.string()), customerId: v.optional(v.id('customers')) },
  returns: openResult,
  handler: async (ctx, args): Promise<Infer<typeof openResult>> => {
    if (args.customerId !== undefined) return customerPage(ctx, await requireCustomerSubject(ctx, 'any', args.customerId), args.visit);
    if (args.visit === undefined) refuse('invalid_input', 'Open a visit or a customer.');
    const { actor, source, customer, customerIds } = await requireVisitSubject(ctx, 'any', args.visit);
    return customer ? customerPage(ctx, { actor, customer, customerIds }, args.visit) : unlinkedPage(ctx, actor, source);
  },
});

const pastForm = v.object({
  id: v.id('visitFormAnswers'), formKey: v.string(), name: v.string(), date: v.string(), complete: v.boolean(),
  /** The switch that lets someone read it, and whether some of it is health information. */
  need: customerPermission, health: v.boolean(),
});
const pastResult = v.object({
  forms: v.array(pastForm), more: v.boolean(),
  /** No kind of form is closed to this person, so an empty list really is empty. From the settings, never from the customer's forms. */
  everyKind: v.boolean(),
});
/**
 * The customer's filled-in forms, newest first, to open one from the page (visits/answers:compare reads it,
 * with its own checks). Only forms this person may open: the form's switch, or `care`. No answers here.
 */
export const pastForms = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers') },
  returns: pastResult,
  handler: async (ctx, args): Promise<Infer<typeof pastResult>> => listPastForms(ctx, await requireCustomerSubject(ctx, 'any', args.customerId)),
});

const pastBooking = v.object({
  id: v.string(), date: v.string(), service: v.string(),
  answers: v.array(v.object({ key: v.string(), label: v.string(), value: v.union(v.string(), v.number(), v.boolean()) })),
});
/**
 * What this customer answered when booking or before a service, newest first: their own only, also of a booking
 * that is another guest's by now. As far as this person may read it (opensQuestion): empty without `care` and
 * `treat`, and without `care` only of today.
 */
export const pastBookings = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers') },
  returns: v.object({ bookings: v.array(pastBooking) }),
  handler: async (ctx, args) => ({ bookings: await listPastBookings(ctx, await requireCustomerSubject(ctx, 'any', args.customerId)) }),
});

const change = { visit: v.string(), seen, operationKey: v.string() };
const statusChange = { ...change, expectedAppointmentRevision: v.number() };
const changed = v.object({ revision: v.number(), appointmentRevision: v.union(v.null(), v.number()) });

export const arrive = customerMutation({
  permission: 'book', args: statusChange, returns: changed,
  handler: (ctx, args) => moveVisit(ctx, 'book', 'arrived', args),
});

const startResult = v.union(
  v.object({ kind: v.literal('started'), revision: v.number(), appointmentRevision: v.number() }),
  v.object({ kind: v.literal('blocked'), code: v.string(), message: v.string(), missing: v.array(missingForm) }),
);
/**
 * Starts, or says what is missing and saves nothing.
 * - `startWithout`: the form keys the person saw and chose to start without: visitGate's `accepted`, recorded once started.
 * - `startAnyway`: the same for someone without `forms`, who is told only how many are missing.
 * - `beforeService`: answers to the booking's before-service questions, saved with the start.
 */
export const start = customerMutation({
  permission: 'treat',
  args: {
    ...statusChange, startWithout: v.optional(v.array(v.string())), startAnyway: v.optional(v.number()),
    /** The `answerId`s of `newWarnings` (visit:open) the person had read when they tapped. */
    read: v.optional(v.array(v.id('visitFormAnswers'))),
    beforeService: v.optional(v.object({ expectedRevision: v.number(), answers: intakeAnswersValidator })),
  },
  returns: startResult,
  handler: (ctx, args) => startVisit(ctx, args),
});

export const finish = customerMutation({
  permission: 'treat', args: statusChange, returns: changed,
  handler: (ctx, args) => moveVisit(ctx, 'treat', 'completed', args),
});

/** "I've read it", on a running treatment: `read` names every `answerId` of `newWarnings` (visit:open). */
export const confirmRead = customerMutation({
  permission: 'treat', args: { ...change, read: v.array(v.id('visitFormAnswers')) }, returns: v.object({ revision: v.number() }),
  handler: (ctx, args) => readWhileRunning(ctx, args),
});

// The page's own steps only (isOwnStep in shared/visitSteps). The handler checks the step's own `need`.
const stepChange = { ...change, stepId: v.string() };
const stepChanged = v.object({ revision: v.number() });

export const completeStep = customerMutation({
  permission: 'any', args: stepChange, returns: stepChanged,
  handler: (ctx, args) => changeStep(ctx, args, 'done'),
});
export const skipStep = customerMutation({
  permission: 'any', args: stepChange, returns: stepChanged,
  handler: (ctx, args) => changeStep(ctx, args, 'skipped'),
});
export const undoStep = customerMutation({
  permission: 'any', args: stepChange, returns: stepChanged,
  handler: (ctx, args) => changeStep(ctx, args, null),
});
