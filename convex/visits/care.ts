import { v } from 'convex/values';
import { customerMutation, customerQuery } from '../auth/model';
import type { MutationCtx } from '../_generated/server';
import { usableGrants } from '../pos/model';
import { pressureAllowed } from '../shared/massagePressure';
import { refuse } from '../shared/refuse';
import { requireCustomerSubject } from './model';
import { ensureVisit, finishSteps, isRepeat, operationOf, requireVisitSubject, requireVisitWrite, saveVisit, type VisitSubject } from './private/visits';
import { gentleRuns } from './private/gate';
import {
  askedChoices, bodyMapOf, careHistory, careNoteOf, cleanNote, cleanSpots, cleanText, keepBefore, mapBefore, pressureNow, scentChoices, type Pressure,
} from './private/care';
import { writeManualWarning } from './private/manualWarning';
import { staffNames } from './private/staffNames';
import { bodySpot, pressure, seen } from './validators';

/** Body map, pressure and scent, the visit's note, and the last visits. Part G2 owns this file. */

/** `seen.revision` is the visit's; each edit keeps the version before it (visitCareEdits). */
const change = { visit: v.string(), seen, operationKey: v.string() };
const changed = v.object({ revision: v.number() });
const choice = { pressure: v.union(v.null(), pressure), scent: v.union(v.null(), v.string()) };

type Subject = VisitSubject & { customer: NonNullable<VisitSubject['customer']> };

/** What every write here needs: a linked customer and a key, and the answer for the same write sent again. */
async function writing(ctx: MutationCtx, subject: VisitSubject, what: string, args: { operationKey: string }, row: typeof bodyMapOf | typeof careNoteOf) {
  const { operationKey } = args;
  if (!subject.customer) refuse('customer_needed', 'Link a customer to this visit first.');
  if (!operationKey || operationKey.length > 100) refuse('invalid_input', 'Open the visit again.');
  const { visit } = subject;
  const operation = await operationOf(what, subject.actor.email, args);
  const repeat = visit && (isRepeat(visit, operation) || isRepeat(await row(ctx, visit._id), operation));
  return { subject: subject as Subject, operation, repeat: repeat ? { revision: visit.revision } : null };
}

const treatmentDone = ({ source }: VisitSubject) => source.kind === 'appointment' && source.appointment.status === 'completed';

/** While a doctor's rule runs, more than gentle is refused, with no reason. A finished visit only records what was done. */
async function checkPressure(ctx: MutationCtx, subject: Subject, chosen: Pressure | null | undefined) {
  const gentle = !treatmentDone(subject) && await gentleRuns(ctx, subject.customerIds, subject.source.date);
  if (chosen && !pressureAllowed(chosen, gentle)) refuse('gentle_only', 'Gentle only today.');
  return gentle;
}

/** Confirms the body map and ticks its step. `pressure` and `scent` left out stay as they are. */
export const saveMap = customerMutation({
  permission: 'treat',
  args: { ...change, spots: v.array(bodySpot), note: v.optional(v.string()), pressure: v.optional(choice.pressure), scent: v.optional(choice.scent) },
  returns: changed,
  handler: async (ctx, args) => {
    const { subject, operation, repeat } = await writing(ctx, await requireVisitWrite(ctx, 'treat', args), 'map', args, bodyMapOf);
    if (repeat) return repeat;
    const gentle = await checkPressure(ctx, subject, args.pressure);
    const spots = cleanSpots(args.spots);
    const visit = await ensureVisit(ctx, subject.source, subject.actor.email, args.seen);
    const row = await bodyMapOf(ctx, visit._id);
    const chosen = pressureNow(args.pressure === undefined ? row?.pressure : args.pressure ?? undefined, gentle, treatmentDone(subject));
    const scent = args.scent === undefined ? row?.scent : cleanText(args.scent, 40, 'scent');
    const note = args.note === undefined ? row?.note : cleanText(args.note, 500, 'note');
    const fields = { spots, pressure: chosen ?? undefined, scent, note };
    const written = { ...operation, by: subject.actor.email, at: Date.now() };
    if (!row) {
      await ctx.db.insert('bodyMaps', { customerId: subject.customer._id, visitId: visit._id, date: visit.date, spots, ...(chosen ? { pressure: chosen } : {}), ...(scent ? { scent } : {}), ...(note ? { note } : {}), revision: 1, ...written });
    } else if (await keepBefore(ctx, row, mapBefore(row), mapBefore(fields), subject.actor.email) || row.unmapped) {
      await ctx.db.patch(row._id, { ...fields, unmapped: undefined, revision: row.revision + 1, ...written });
    }
    const saved = await saveVisit(ctx, visit, operation, { steps: await finishSteps(ctx, visit, step => step.kind === 'body', subject.actor.email) });
    return { revision: saved.revision };
  },
});

/** The doctor's "gentle only" wins over the choice. What is left out stays as it is. */
export const savePreferences = customerMutation({
  permission: 'treat',
  args: { ...change, pressure: v.optional(choice.pressure), scent: v.optional(choice.scent) },
  returns: changed,
  handler: async (ctx, args) => {
    const { subject, operation, repeat } = await writing(ctx, await requireVisitWrite(ctx, 'treat', args), 'preferences', args, bodyMapOf);
    if (repeat) return repeat;
    await checkPressure(ctx, subject, args.pressure);
    const visit = await ensureVisit(ctx, subject.source, subject.actor.email, args.seen);
    const row = await bodyMapOf(ctx, visit._id);
    const chosen = args.pressure === undefined ? row?.pressure : args.pressure ?? undefined;
    const scent = args.scent === undefined ? row?.scent : cleanText(args.scent, 40, 'scent');
    const written = { ...operation, by: subject.actor.email, at: Date.now() };
    if (!row) {
      await ctx.db.insert('bodyMaps', { customerId: subject.customer._id, visitId: visit._id, date: visit.date, spots: [], unmapped: true, ...(chosen ? { pressure: chosen } : {}), ...(scent ? { scent } : {}), revision: 1, ...written });
    } else {
      const fields = { ...row, pressure: chosen, scent };
      if (await keepBefore(ctx, row, mapBefore(row), mapBefore(fields), subject.actor.email)) {
        await ctx.db.patch(row._id, { pressure: fields.pressure, scent, revision: row.revision + 1, ...written });
      }
    }
    return { revision: (await saveVisit(ctx, visit, operation)).revision };
  },
});

/** The words a warning can hold; longer ones are all kept in its details. */
const WARNING = 200;

/**
 * Saves the visit's note and ticks its step. `base` is the revision of the note the draft started from,
 * 0 for none: a note saved by someone else since is never replaced unseen. `warn` also keeps the words
 * as a warning at every visit.
 */
export const saveNote = customerMutation({
  permission: 'note',
  args: { ...change, text: v.string(), quick: v.array(v.string()), base: v.number(), warn: v.optional(v.boolean()) },
  returns: changed,
  handler: async (ctx, args) => {
    const { subject, operation, repeat } = await writing(ctx, await requireVisitWrite(ctx, 'note', args), 'note', args, careNoteOf);
    if (repeat) return repeat;
    const fields = cleanNote(args.text, args.quick);
    const visit = await ensureVisit(ctx, subject.source, subject.actor.email, args.seen);
    const row = await careNoteOf(ctx, visit._id);
    if ((row?.revision ?? 0) !== args.base) refuse('note_changed', 'Someone else saved a note. Check both and save again.');
    const written = { ...operation, by: subject.actor.email, at: Date.now() };
    if (!row) {
      await ctx.db.insert('careNotes', { customerId: subject.customer._id, visitId: visit._id, date: visit.date, ...fields, revision: 1, ...written });
    } else if (await keepBefore(ctx, row, { kind: 'note', text: row.text, quick: row.quick }, { kind: 'note', ...fields }, subject.actor.email)) {
      await ctx.db.patch(row._id, { ...fields, revision: row.revision + 1, ...written });
    }
    if (args.warn) {
      const words = fields.text || fields.quick.join(', ');
      const long = words.length > WARNING;
      await writeManualWarning(ctx, subject, {
        text: long ? `${words.slice(0, WARNING - 1)}…` : words, ...(long ? { detail: words } : {}),
        sensitivity: 'care', operationKey: `${args.operationKey}:note`,
      });
    }
    const saved = await saveVisit(ctx, visit, operation, { steps: await finishSteps(ctx, visit, step => step.kind === 'note', subject.actor.email) });
    return { revision: saved.revision };
  },
});

const currentResult = v.object({
  /** With `treat` or `care`; absent otherwise. `mapped` false: only pressure or scent was chosen so far. */
  map: v.optional(v.object({
    mapped: v.boolean(), spots: v.array(bodySpot), ...choice, note: v.union(v.null(), v.string()),
    /** What the customer already answered for this visit: shown, not asked again. */
    asked: v.array(v.object({ key: v.union(v.literal('pressure'), v.literal('scent')), value: v.string(), from: v.union(v.literal('booking'), v.literal('visit')) })),
    scents: v.array(v.string()),
    /** A doctor's rule says to go gently. No reason. */
    gentle: v.boolean(),
  })),
  /** With `note`: the revision of the visit's note, 0 for none. Never its words. */
  noteVersion: v.optional(v.number()),
  /** With `care`; null when nothing is written yet. */
  note: v.optional(v.union(v.null(), v.object({ text: v.string(), quick: v.array(v.string()), by: v.string(), at: v.number() }))),
});

/** What is saved on this visit so far, for the parts of the page that change it. */
export const current = customerQuery({
  permission: 'any',
  args: { visit: v.string() },
  returns: currentResult,
  handler: async (ctx, args) => {
    const subject = await requireVisitSubject(ctx, 'any', args.visit);
    const { actor, customerIds, source, visit } = subject;
    const care = actor.permissions.includes('care'), treat = care || actor.permissions.includes('treat');
    const writer = actor.permissions.includes('note');
    if (!treat && !writer) refuse('not_authorized', 'Not authorized');
    const theirs = <T extends { customerId: (typeof customerIds)[number] }>(row: T | null) => row && customerIds.includes(row.customerId) ? row : null;
    const [map, note, gentle, asked, scents] = await Promise.all([
      visit && treat ? bodyMapOf(ctx, visit._id).then(theirs) : null, visit && (care || writer) ? careNoteOf(ctx, visit._id).then(theirs) : null,
      treat && !treatmentDone(subject) && gentleRuns(ctx, customerIds, source.date), treat ? askedChoices(ctx, subject) : null, treat ? scentChoices(ctx, subject) : null,
    ]);
    return {
      ...(asked && scents ? { map: {
        mapped: !!map && !map.unmapped, spots: map?.spots ?? [], pressure: pressureNow(map?.pressure, gentle, treatmentDone(subject)), scent: map?.scent ?? null,
        note: map?.note ?? null, asked, scents, gentle,
      } } : {}),
      ...(writer ? { noteVersion: note?.revision ?? 0 } : {}),
      ...(care ? { note: note ? { text: note.text, quick: note.quick, by: await staffNames(ctx)(note.by), at: note.at } : null } : {}),
    };
  },
});

const historyResult = v.object({
  /** This person reads every note: the visits' own and the bookings'. */
  everyNote: v.boolean(),
  visits: v.array(v.object({
    visitId: v.union(v.null(), v.id('visits')), key: v.string(), date: v.string(), activityKey: v.string(), what: v.string(), withName: v.union(v.null(), v.string()),
    /** The booking's own note, apart from the visit's; only for who may read booking notes and has `care`. */
    booking: v.optional(v.string()),
    map: v.optional(v.object({ spots: v.array(bodySpot), mapped: v.boolean(), ...choice, note: v.union(v.null(), v.string()) })),
    note: v.optional(v.object({ text: v.string(), quick: v.array(v.string()), by: v.string(), at: v.number() })),
  })),
  more: v.boolean(),
});
/**
 * Last visits, newest first, at most 20. `map` needs `treat` or `care`; `note` needs `care`. A part left
 * out is absent, not empty. `before` is a visit's address: only visits older than that one.
 */
export const history = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers'), activityKey: v.optional(v.string()), before: v.optional(v.string()), limit: v.number() },
  returns: historyResult,
  handler: async (ctx, args) => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'any', args.customerId);
    if (!actor.permissions.includes('care') && !actor.permissions.includes('treat')) refuse('not_authorized', 'Not authorized');
    return careHistory(ctx, actor, customerIds, args);
  },
});

const packagesResult = v.object({
  /** `at`: the branch that sold it, when that is not one of the person's. */
  packages: v.array(v.object({ name: v.string(), left: v.number(), total: v.number(), until: v.number(), at: v.union(v.null(), v.string()) })),
  more: v.boolean(),
});
const PACKAGES = 10;
/** Package sessions the customer can still use, at any branch, soonest to run out first. Read only, never money. */
export const packages = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers') },
  returns: packagesResult,
  handler: async (ctx, args) => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'any', args.customerId);
    // eslint-disable-next-line convex-queries/no-clock -- package expiry; the visit page asks again each day through `seenOn`
    const grants = (await usableGrants(ctx, customerIds, Date.now()))
      .filter(grant => grant.paidUnits + grant.goodwillUnits > 0).sort((a, b) => a.expiresAt - b.expiresAt);
    return {
      more: grants.length > PACKAGES,
      packages: await Promise.all(grants.slice(0, PACKAGES).map(async grant => ({
        name: (await ctx.db.get(grant.packageVersionId))?.name ?? 'Package', left: grant.paidUnits + grant.goodwillUnits, total: grant.total, until: grant.expiresAt,
        at: actor.companyScope || actor.branchIds.includes(grant.branchId) ? null : (await ctx.db.get(grant.branchId))?.name ?? 'another branch',
      }))),
    };
  },
});
