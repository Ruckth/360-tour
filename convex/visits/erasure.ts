/**
 * Erasing a customer: the owner's own action, apart from deleting files. It covers the person and every
 * profile merged into theirs, and has three parts. **Look** changes nothing: it lists what elsewhere may be
 * theirs (another person's booking with their number, a chat nobody linked). The owner **decides**, line by
 * line; nothing is ticked for them. **Erase** then changes the rows linked to the person and the ticked
 * ones. The profile is blank and closed at once; the rest goes in small batches that go on where they
 * stopped. Rows the resort must keep (stays, bills, appointments) stay and say "Erased customer"; issued
 * papers stay as issued. The list stays afterwards, without names.
 */
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc, Id, TableNames } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffMutation, staffQuery } from '../auth/model';
import { flags } from '../lib/env';
import { customerProfiles } from '../pos/model';
import { refuse } from '../shared/refuse';
import { blockers, pointsLost, questions, TOO_MANY } from './private/erasure/before';
import { beginErasing, beginLook, goOver, isOld, seenNow } from './private/erasure/begin';
import { WHOLE } from './private/erasure/find';
import { cleanName, emptyIdentity, finder } from './private/erasure/identity';
import { ALL_LINES, dropLine, DONE_PLACE, showLine } from './private/erasure/lines';
import { restart, STALE_MS } from './private/erasure/restart';
import { ERASURE_STAGES } from './private/erasure/rules';
import { heldRecords } from './private/held';
import { erasureKind, erasurePhase, erasureReason, erasureStatus, erasureUnsearched } from './validators';

const state = v.union(v.literal('none'), erasureStatus);
/** Lines ticked with one tap. */
const TICKED_AT_ONCE = 100;
const PAGE = 50;

async function latestJob(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<Doc<'careErasureJobs'> | null> {
  const jobs = await Promise.all(customerIds.map(id => ctx.db.query('careErasureJobs').withIndex('by_customerId_and_startedAt', q => q.eq('customerId', id)).order('desc').first()));
  return jobs.reduce<Doc<'careErasureJobs'> | null>((last, job) => job && (!last || job.startedAt > last.startedAt) ? job : last, null);
}

/** The profiles this is about, and their job. */
async function about(ctx: QueryCtx, customerId: Id<'customers'>) {
  const profiles = await customerProfiles(ctx, customerId);
  const customerIds = profiles.map(profile => profile._id);
  return { profiles, customerIds, job: await latestJob(ctx, customerIds) };
}

/**
 * The owner's while CUSTOMER_ERASE_ENABLED is on, with the visit page or, after that is switched off, for
 * anyone it already holds records about: they can still ask to be erased.
 */
async function mayErase(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], job: Doc<'careErasureJobs'> | null) {
  if (!flags.customerErase()) return false;
  return flags.customerVisit() || (await heldRecords(ctx, customerIds)).length > 0 || job !== null;
}
const switchedOff = (): never => refuse('refused', 'Erasing customers is switched off.');

/** Whether "Erase customer" is offered; asked when the owner opens the profile's menu. */
export const available = staffQuery({
  capability: 'manageTeam',
  args: { customerId: v.id('customers') },
  returns: v.boolean(),
  handler: async (ctx, { customerId }) => {
    const { customerIds, job } = await about(ctx, customerId);
    return mayErase(ctx, customerIds, job);
  },
});

/** For the dialog: what must be finished first, what to come may be theirs, and the points they lose. */
export const preview = staffQuery({
  capability: 'manageTeam',
  args: { customerId: v.id('customers') },
  returns: v.object({
    blockers: v.array(v.object({ label: v.string(), todo: v.string(), href: v.string() })),
    questions: v.array(v.object({ label: v.string(), href: v.string() })),
    points: v.number(),
  }),
  handler: async (ctx, { customerId }) => {
    const { profiles, customerIds, job } = await about(ctx, customerId);
    if (!profiles[0]) refuse('customer_unavailable', 'This customer no longer exists.');
    if (!await mayErase(ctx, customerIds, job)) switchedOff();
    return { blockers: await blockers(ctx, customerIds), questions: await questions(ctx, profiles), points: await pointsLost(ctx, customerIds) };
  },
});

export const status = staffQuery({
  capability: 'manageTeam',
  args: { customerId: v.id('customers') },
  returns: v.object({
    state, phase: v.union(v.null(), erasurePhase), startedAt: v.union(v.null(), v.number()), lookedAt: v.union(v.null(), v.number()),
    /** The look can't be used any more: a day has passed, or the profile changed. */
    old: v.boolean(),
    changed: v.number(),
    /** How far the steps are, from 0 to 100. */
    progress: v.number(),
    /** The step a failed or retried job stopped at: a table's name, never anybody's words. */
    stoppedAt: v.union(v.null(), v.string()),
    /** Lines on the list once it is done looking: how many, how many ticked, and how many "their number now" are not ticked. */
    lines: v.number(), ticked: v.number(), numberNow: v.number(),
    cut: v.boolean(), unsearched: v.array(erasureUnsearched),
  }),
  handler: async (ctx, { customerId }) => {
    const { profiles, job } = await about(ctx, customerId);
    if (!job) return { state: 'none' as const, phase: null, startedAt: null, lookedAt: null, old: false, changed: 0, progress: 0, stoppedAt: null, lines: 0, ticked: 0, numberNow: 0, cut: false, unsearched: [] as Doc<'careErasureJobs'>['unsearched'] };
    const stages = ERASURE_STAGES[job.phase];
    // Counted once nothing moves any more.
    const lines = job.status === 'running' ? [] : await ctx.db.query('careErasureFinds').withIndex('by_jobId_and_place', q => q.eq('jobId', job._id).lt('place', DONE_PLACE)).take(ALL_LINES);
    return {
      state: job.status, phase: job.phase, startedAt: job.startedAt, lookedAt: job.lookedAt,
      old: job.phase === 'look' && job.status !== 'running' && (isOld(job) || job.seen !== await seenNow(profiles)),
      changed: job.removed, progress: Math.round(100 * Math.max(0, stages.indexOf(job.stage)) / stages.length), stoppedAt: job.error ?? null,
      lines: lines.length, ticked: lines.filter(line => line.state === 'ticked').length,
      numberNow: lines.filter(line => line.reason === 'numberNow' && !line.ahead && line.state === 'open' && (job.phase === 'look' || WHOLE.includes(line.kind))).length,
      cut: job.cut === true, unsearched: job.unsearched,
    };
  },
});

/** One page of the list, by kind. Names are read off the rows, and only until the erasing begins. */
export const lines = staffQuery({
  capability: 'manageTeam',
  args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({
    id: v.id('careErasureFinds'), kind: erasureKind, reason: erasureReason, ticked: v.boolean(), changed: v.boolean(), late: v.boolean(),
    /** After the erasing only what goes as a whole can still be ticked; the rest is opened and edited by hand. */
    canTick: v.boolean(), gone: v.boolean(),
    /** The chat's channel, or what kind of record a note is in. */
    what: v.union(v.null(), v.string()),
    href: v.union(v.null(), v.string()), date: v.union(v.null(), v.number(), v.string()), name: v.union(v.null(), v.string()),
    /** The other customer the row is linked to. */
    owner: v.union(v.null(), v.string()),
    /** The words around theirs, in a note. */
    around: v.union(v.null(), v.string()),
  })),
  handler: async (ctx, { customerId, paginationOpts }) => {
    const { customerIds, job } = await about(ctx, customerId);
    if (!job) return { page: [], isDone: true, continueCursor: '' };
    const page = await ctx.db.query('careErasureFinds').withIndex('by_jobId_and_place', q => q.eq('jobId', job._id).lt('place', DONE_PLACE))
      .paginate({ ...paginationOpts, numItems: Math.min(PAGE, Math.max(1, paginationOpts.numItems)) });
    const identity = job.identity ?? emptyIdentity();
    const subject = { ids: new Set<string>(customerIds), identity, find: finder(identity), rows: new Map(), chats: new Set<string>() };
    return { ...page, page: await Promise.all(page.page.map(line => showLine(ctx, subject, job, line))) };
  },
});

/** Erasures that stopped and need the owner: one line each on the customers list until they are done. */
export const unfinished = staffQuery({
  capability: 'manageTeam',
  args: {},
  returns: v.array(v.object({ customerId: v.id('customers'), startedAt: v.number() })),
  handler: async ctx => {
    const rows = await Promise.all((['failed', 'running'] as const).map(status =>
      ctx.db.query('careErasureJobs').withIndex('by_phase_and_status_and_updatedAt', q => q.eq('phase', 'erase').eq('status', status)).take(20)));
    return rows.flat().filter(job => job.error !== undefined).map(job => ({ customerId: job.customerId, startedAt: job.startedAt }));
  },
});

/** Starts a job again that failed or lost its schedule; true when there was one under way. */
async function carryOn(ctx: Parameters<typeof restart>[0], job: Doc<'careErasureJobs'> | null) {
  if (job?.status !== 'failed' && job?.status !== 'running') return false;
  if (job.status === 'failed' || job.updatedAt < Date.now() - STALE_MS) await restart(ctx, job);
  return true;
}

/**
 * Looks for what elsewhere may be this person's; it changes nothing. For somebody already erased it goes
 * over their rows once more instead. Asking while one is under way starts nothing.
 */
export const look = staffMutation({
  capability: 'manageTeam',
  args: { customerId: v.id('customers') },
  returns: v.null(),
  handler: async (ctx, { customerId }) => {
    const { profiles, customerIds, job } = await about(ctx, customerId);
    if (!profiles[0]) refuse('customer_unavailable', 'This customer no longer exists.');
    // An erasing already begun is finished with the switch off too; a look is not.
    if (job?.phase === 'erase' && await carryOn(ctx, job)) return null;
    if (!await mayErase(ctx, customerIds, job)) switchedOff();
    if (await carryOn(ctx, job)) return null;
    if (job?.phase === 'erase') await goOver(ctx, job, ctx.staff.email, job.operationKey, false);
    else await beginLook(ctx, profiles, job, ctx.staff.email);
    return null;
  },
});

/** The owner's list while it can be changed: after a look, and once the erasing is through. */
async function openList(ctx: QueryCtx, customerId: Id<'customers'>) {
  const { job } = await about(ctx, customerId);
  if (job?.status !== 'ready' && job?.status !== 'completed') return refuse('stale', 'This list is not ready. Reload it and try again.');
  return job;
}

/** Ticks or unticks lines. `lines: 'numberNow'` ticks every one found by their number or address now, but no stay or visit still to come: those are ticked one by one. */
export const tick = staffMutation({
  capability: 'manageTeam',
  args: { customerId: v.id('customers'), lines: v.union(v.literal('numberNow'), v.array(v.id('careErasureFinds'))), ticked: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await openList(ctx, args.customerId);
    if (args.lines !== 'numberNow' && args.lines.length > TICKED_AT_ONCE) refuse('refused', `Tick up to ${TICKED_AT_ONCE} at a time.`);
    const chosen = args.lines === 'numberNow'
      ? (await ctx.db.query('careErasureFinds').withIndex('by_jobId_and_place', q => q.eq('jobId', job._id).lt('place', DONE_PLACE)).take(ALL_LINES)).filter(line => line.reason === 'numberNow' && !(args.ticked && line.ahead))
      : await Promise.all(args.lines.map(id => ctx.db.get(id)));
    for (const line of chosen) {
      if (line?.jobId !== job._id || line.state === 'done') { if (args.lines === 'numberNow') continue; return refuse('stale', 'This list has changed. Reload it and try again.'); }
      if (job.phase === 'erase' && !WHOLE.includes(line.kind)) { if (args.lines === 'numberNow') continue; return refuse('refused', 'Open this one and change it by hand.'); }
      const next = args.ticked ? 'ticked' as const : 'open' as const;
      if (line.state !== next) await ctx.db.patch(line._id, { state: next });
    }
    return null;
  },
});

/** Takes a line off after the erasing, once its record was changed or is gone and the owner has seen to it. */
export const dismiss = staffMutation({
  capability: 'manageTeam',
  args: { customerId: v.id('customers'), line: v.id('careErasureFinds') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await openList(ctx, args.customerId), line = await ctx.db.get(args.line);
    if (!line || line.jobId !== job._id) return null;
    const id = ctx.db.normalizeId(line.table as TableNames, line.rowId), gone = !id || !await ctx.db.get(id);
    if (job.phase !== 'erase' || !line.changed && !gone) refuse('refused', 'This record still says the same. Open it and change it first.');
    const counted = { lines: job.lines };
    await dropLine(ctx, counted, line);
    await ctx.db.patch(job._id, counted);
    return null;
  },
});

/**
 * Starts erasing with what is ticked now, or tries one that stopped again. For somebody already erased it
 * takes the chats, leads and consents ticked since. Asking twice is safe: one job runs at a time, and one
 * operation key starts one erasing.
 */
export const erase = staffMutation({
  capability: 'manageTeam',
  args: { customerId: v.id('customers'), confirmName: v.string(), operationKey: v.string() },
  returns: v.object({ state }),
  handler: async (ctx, args) => {
    const { profiles, customerIds, job } = await about(ctx, args.customerId);
    const [customer] = profiles;
    if (!customer) refuse('customer_unavailable', 'This customer no longer exists.');
    // One already begun is finished with the switch off too; nothing new starts.
    if (job?.phase === 'erase' && await carryOn(ctx, job)) return { state: 'running' as const };
    if (job?.phase === 'erase' && job.operationKey === args.operationKey) return { state: job.status };
    if (!await mayErase(ctx, customerIds, job)) switchedOff();
    if (job?.phase === 'erase') {
      await goOver(ctx, job, ctx.staff.email, args.operationKey, true);
      return { state: 'running' as const };
    }
    if (job?.status !== 'ready') return refuse('look_first', 'Look for their records first.');
    if (isOld(job)) refuse('look_first', 'This list is more than a day old. Look again first.');
    if (job.seen !== await seenNow(profiles)) refuse('look_first', 'Their profile changed since the look. Look again first.');
    if (cleanName(args.confirmName) !== cleanName(customer.name)) refuse('name_mismatch', 'Type the customer’s name exactly as shown to erase them.');
    for (const id of customerIds) {
      if (await ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', id).eq('status', 'running')).first()) {
        refuse('merge_running', 'Finish the merge into this customer first.');
      }
    }
    const open = await blockers(ctx, customerIds);
    if (open.some(item => item.todo === TOO_MANY)) refuse('refused', TOO_MANY);
    if (open.length) refuse('refused', `Finish these first: ${open.map(item => item.label).join(', ')}.`);
    await beginErasing(ctx, profiles, job, ctx.staff.email, args.operationKey);
    return { state: 'running' as const };
  },
});
