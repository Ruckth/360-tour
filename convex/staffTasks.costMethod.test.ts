// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { cancelCostMethodChange, changeCostMethod } from './commerce/private/costMethodChange';
import { canRunTask } from './concierge/staffTasks/registry';
import { changeCostMethodTask } from './commerce/private/aiTasks/changeCostMethod';
import { resolveCommerceSettings } from './commerce/validators';
import { staffCapabilities, type StaffActor } from './auth/model';
import { createHarness } from './testing/harness';
import { asTestOwner } from './testing/staff.test-support';
import type schema from './schema';
import { DAY_MS, resortMidnight } from './shared/time';

/*
 * Ask AI's third job: change the stock cost method from the 1st of a future month, with Undo until it starts. The work is
 * commerce's own helper (the operator command uses it too), run as the real owner, keyed ask-ai:<changeId>.
 */

type T = TestConvex<typeof schema>;
const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const PARTNER = { email: 'partner@example.com', emailVerified: true, tokenIdentifier: 'issuer|partner' };
// Resort noon on 21 Dec 2026; the next month starts at resort midnight on 1 Jan 2027.
const NOW = Date.UTC(2026, 11, 21, 5);
const JAN = resortMidnight('2027-01-01');
const FEB = resortMidnight('2027-02-01');
// About 70 days ahead: past the 30-day list, so its undo stays open in the open-undo index.
const MAR = resortMidnight('2027-03-01');
const REF = 'RD 0702/2569-118';
type Args = { method: 'fifo' | 'average'; startDate: string; approvalRef: string; reason: string };
const args: Args = { method: 'average', startDate: '2027-01-01', approvalRef: REF, reason: 'Approved by the Revenue Department' };
const request = { kind: 'change_cost_method' as const, args };
const changes = api.concierge.staffTasks.changes;

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });

async function setup({ started = true } = {}) {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const settingsId = await t.run(async ctx => ctx.db.insert('commerceSettings', {
    key: 'default', ...resolveCommerceSettings(null),
    ...(started ? { stockCosting: { method: 'fifo' as const, startedAt: NOW - 86_400_000, startedBy: OWNER.email } } : {}),
  }));
  return { t, owner, settingsId };
}

const costing = (t: T) => t.run(async ctx => (await ctx.db.query('commerceSettings').first())!.stockCosting!);
const job = (t: T, id: Id<'_scheduled_functions'>) => t.run(async ctx => (await ctx.db.system.get('_scheduled_functions', id))!);
const pendingMerges = (t: T) => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect())
  .filter(row => row.name.includes('mergeMethod') && row.state.kind === 'pending'));
const audits = (t: T) => t.run(ctx => ctx.db.query('commerceAdjustments').collect());
const history = (fx: Awaited<ReturnType<typeof setup>>) => fx.owner.query(api.commerce.history.staffPage, {
  target: { targetType: 'settings', targetId: fx.settingsId }, paginationOpts: { numItems: 10, cursor: null },
});

async function confirmForward(fx: Awaited<ReturnType<typeof setup>>, over: Partial<Args> = {}) {
  const card = await fx.owner.mutation(changes.prepare, { request: { ...request, args: { ...args, ...over } } });
  const resolution = await fx.owner.mutation(changes.confirm, { changeId: card.changeId, typed: over.approvalRef ?? REF });
  return { card, resolution };
}

/** A command's actor for this grant's email, the way the operator commands build one. */
async function actorFor(ctx: Parameters<Parameters<T['run']>[0]>[0], email: string, role: StaffActor['role'] = 'owner'): Promise<StaffActor> {
  const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', email)).unique())!;
  return {
    email: grant.email, tokenIdentifier: grant.tokenIdentifier ?? `issuer|${email}`, grantId: grant._id, role, companyScope: true,
    branchIds: [], capabilities: staffCapabilities('owner'), pendingInvitation: null,
  };
}

/** An owner chat whose newest staff messages are `texts`, with a turn answering the last one (the AI's tools run then). */
async function chat(fx: Awaited<ReturnType<typeof setup>>, texts: string[], who = OWNER) {
  return await fx.t.run(async ctx => {
    const threadId = await ctx.db.insert('staffAssistantThreads', { tokenIdentifier: who.tokenIdentifier, email: who.email, title: 'Cost method', createdAt: NOW, updatedAt: NOW });
    let messageId: Id<'staffAssistantMessages'> | undefined;
    for (const [index, text] of texts.entries()) {
      messageId = await ctx.db.insert('staffAssistantMessages', { threadId, role: 'staff', text, createdAt: NOW + index });
    }
    await ctx.db.insert('staffAssistantMessages', { threadId, role: 'assistant', text: `The reference is ${REF}, right?`, createdAt: NOW + texts.length });
    await ctx.db.patch(threadId, { pendingTurn: { messageId: messageId!, startedAt: Date.now() } });
    return { threadId, messageId: messageId! };
  });
}

/** What list_recent_changes tells the AI, parsed. */
const aiRecent = async (t: T, threadId: Id<'staffAssistantThreads'>, everyone?: boolean) =>
  (JSON.parse(await t.query(internal.concierge.staffAssistantTurn.recentChanges, { threadId, ...(everyone ? { everyone } : {}) })) as {
    changes: { change_id: string; undo: string; by: string }[];
  }).changes;

async function confirmUndo(fx: Awaited<ReturnType<typeof setup>>, changeId: Id<'staffTaskChanges'>) {
  const card = await fx.owner.mutation(changes.prepareUndo, { changeId });
  const resolution = await fx.owner.mutation(changes.confirm, { changeId: card.changeId });
  return { card, resolution };
}

describe('Ask AI: change the stock cost method', () => {
  it('shows a high-impact card of typed values that can be undone until the month starts, and writes nothing yet', async () => {
    const fx = await setup();
    const card = await fx.owner.mutation(changes.prepare, { request });
    expect(card.card).toEqual({
      rows: [
        { label: 'costMethod', before: { type: 'method', method: 'fifo' }, value: { type: 'method', method: 'average' } },
        { label: 'startsOn', value: { type: 'date', date: '2027-01-01' } },
        { label: 'approvalRef', value: { type: 'text', text: REF } },
        { label: 'reason', value: { type: 'text', text: args.reason } },
      ],
      undo: { type: 'until', at: JAN },
      typedLabel: 'approvalRef',
    });
    expect((await costing(fx.t)).changes).toBeUndefined();
    expect(await pendingMerges(fx.t)).toEqual([]);
    // Confirm needs the approval reference typed again, exactly (spaces aside).
    await expect(fx.owner.mutation(changes.confirm, { changeId: card.changeId })).rejects.toEqual(refusal('typed_mismatch'));
    await expect(fx.owner.mutation(changes.confirm, { changeId: card.changeId, typed: 'RD 0702/2569-119' })).rejects.toEqual(refusal('typed_mismatch'));
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId, typed: `  ${REF.replace(' ', '   ')} ` })).toMatchObject({ status: 'confirmed' });
  });

  it('refuses before valuation starts, a month that started, a day that is not the 1st, the same method and a second waiting change', async () => {
    const notStarted = await setup({ started: false });
    await expect(notStarted.owner.mutation(changes.prepare, { request })).rejects.toEqual(refusal('valuation_not_started'));

    const fx = await setup();
    const prepare = (over: Partial<Args>) => fx.owner.mutation(changes.prepare, { request: { ...request, args: { ...args, ...over } } });
    await expect(prepare({ startDate: '2026-12-01' })).rejects.toEqual(refusal('cost_start_passed'));
    await expect(prepare({ startDate: '2027-01-15' })).rejects.toEqual(refusal('cost_start_not_month_start'));
    // At most 12 months ahead, the form's own list: Dec 2027 is the 12th month start after Dec 2026, Jan 2028 the 13th.
    await expect(prepare({ startDate: '2028-01-01' })).rejects.toEqual(refusal('cost_start_too_far'));
    await expect(prepare({ startDate: '2099-01-01' })).rejects.toEqual(refusal('cost_start_too_far'));
    await expect(prepare({ startDate: '2027-12-01' })).resolves.toMatchObject({ card: { undo: { type: 'until', at: resortMidnight('2027-12-01') } } });
    await expect(prepare({ startDate: '2027-02-30' })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ startDate: 'next month' })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ method: 'fifo' })).rejects.toEqual(refusal('same_cost_method'));
    await expect(prepare({ approvalRef: 'x'.repeat(101) })).rejects.toEqual(refusal('invalid_args'));
    await expect(prepare({ reason: '  ' })).rejects.toEqual(refusal('invalid_args'));
    await confirmForward(fx);
    await expect(prepare({ startDate: '2027-02-01', approvalRef: 'RD-2' })).rejects.toEqual(refusal('cost_change_pending'));
  });

  it('is for owners only', async () => {
    const fx = await setup();
    const manager = fx.t.withIdentity({ email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' });
    await fx.t.run(async ctx => {
      await ctx.db.insert('staffGrants', {
        role: 'manager', email: 'manager@example.com', tokenIdentifier: 'issuer|manager', branchIds: [], createdAt: NOW, updatedAt: NOW, updatedByEmail: OWNER.email,
      });
    });
    expect((await fx.owner.query(api.concierge.staffTasks.catalog.list, {})).map(task => task.kind)).toContain('change_cost_method');
    await expect(manager.mutation(changes.prepare, { request })).rejects.toEqual(refusal('not_authorized'));
    expect(canRunTask(changeCostMethodTask, { role: 'owner', capabilities: staffCapabilities('owner') })).toBe(true);
    expect(canRunTask(changeCostMethodTask, { role: 'manager', capabilities: { ...staffCapabilities('owner') } })).toBe(false);
    // The commerce helper refuses a non-owner on its own, before scheduling anything (the edit must never become an
    // approval request that would leave its merge job behind).
    await expect(fx.t.run(async ctx =>
      await changeCostMethod(ctx, await actorFor(ctx, 'manager@example.com', 'manager'), { to: 'average', effectiveAt: JAN, approvalRef: REF, reason: 'x' }, { clientKey: 'test' })))
      .rejects.toEqual(refusal('STOCK_FORBIDDEN'));
    expect(await pendingMerges(fx.t)).toEqual([]);
  });

  it('records the change as the real owner, via Ask AI, with its merge scheduled and the job id kept', async () => {
    const fx = await setup();
    const { card, resolution } = await confirmForward(fx);
    expect(resolution).toEqual({ status: 'confirmed', result: { rows: [{ label: 'costChange', value: { type: 'state', on: true } }] } });
    // Confirm re-checks the method in effect before the change too, so one recorded in between makes the card stale.
    const stored = await fx.t.run(async ctx => (await ctx.db.get(card.changeId))!);
    expect(stored.expect).toEqual({ from: 'fifo', to: 'average', effectiveAt: JAN });
    // The card's "Undo until" (the preview's undoUntil) is the run's own undo limit.
    expect(card.card.undo).toEqual({ type: 'until', at: stored.undo!.until });
    // Its limit is 11 days off, inside the 30-day list, so the open-undo index does not need it.
    expect(stored.undoUntil).toBeUndefined();
    const [recorded] = (await costing(fx.t)).changes!;
    expect(recorded).toMatchObject({
      from: 'fifo', to: 'average', effectiveAt: JAN, approvalRef: REF, reason: args.reason, by: OWNER.email, origin: { via: 'askAi', changeId: card.changeId },
    });
    expect(await job(fx.t, recorded.mergeJobId!)).toMatchObject({ name: expect.stringContaining('mergeMethod'), scheduledTime: JAN, state: { kind: 'pending' } });
    const [audit] = await audits(fx.t);
    expect(audit).toMatchObject({
      actor: OWNER.tokenIdentifier, actorLabel: OWNER.email, clientKey: `ask-ai:${card.changeId}`,
      origin: { via: 'askAi', changeId: card.changeId },
      after: { stockCosting: expect.objectContaining({ changes: 1, changeTo: 'average', changeEffectiveAt: JAN }) },
    });
    expect((await history(fx)).page.map(entry => entry.fact)).toEqual([{ key: 'valuationMethodChanged', args: { method: 'average', date: JAN } }]);
  });

  it('undo before the date takes the change back and cancels its merge, with a fixed reason on History', async () => {
    const fx = await setup();
    const { card: forward } = await confirmForward(fx);
    const jobId = (await costing(fx.t)).changes![0].mergeJobId!;

    const { card: undo, resolution } = await confirmUndo(fx, forward.changeId);
    // Worded as taking the waiting change back, not as a new change, and no typed value to take something off.
    expect(undo.card.rows).toEqual([
      { label: 'cancelsChangeTo', value: { type: 'method', method: 'average' } },
      { label: 'plannedStart', value: { type: 'date', date: '2027-01-01' } },
      { label: 'staysOn', value: { type: 'method', method: 'fifo' } },
      { label: 'approvalRef', value: { type: 'text', text: REF } },
    ]);
    expect(undo.card.typedLabel).toBeUndefined();
    expect(resolution).toEqual({ status: 'confirmed', result: { rows: [{ label: 'costChange', value: { type: 'state', on: false } }] } });
    expect((await costing(fx.t)).changes).toEqual([]);
    expect((await job(fx.t, jobId)).state.kind).toBe('canceled');
    expect(await pendingMerges(fx.t)).toEqual([]);
    const cancelAudit = (await audits(fx.t)).slice(-1)[0]!;
    expect(cancelAudit).toMatchObject({
      actorLabel: OWNER.email, clientKey: `ask-ai:${undo.changeId}`, origin: { via: 'askAi', changeId: undo.changeId },
      // A fixed reason History translates; the approval reference stays in the edit's input.
      reasonCode: 'cancelledBeforeStart',
      before: { stockCosting: expect.objectContaining({ changes: 1, changeTo: 'average' }) },
      after: { stockCosting: expect.objectContaining({ changes: 0, changeTo: null }) },
    });
    expect(cancelAudit.reasonText).toBeUndefined();
    const [cancelled] = (await history(fx)).page;
    expect(cancelled.fact).toEqual({ key: 'valuationMethodChangeCancelled', args: { method: 'average', date: JAN } });
    expect(cancelled.staff).toMatchObject({ reason: 'cancelledBeforeStart', reasonText: null });

  });

  it('a redo asks for the reference again and records the change with a new merge', async () => {
    const fx = await setup();
    const { card: forward } = await confirmForward(fx);
    const jobId = (await costing(fx.t)).changes![0].mergeJobId!;
    const { card: undo } = await confirmUndo(fx, forward.changeId);

    // Redo (the undo of the undo) puts the same change back with a new merge, after the reference is typed again.
    const redo = await fx.owner.mutation(changes.prepareUndo, { changeId: undo.changeId });
    expect(redo.card).toMatchObject({ typedLabel: 'approvalRef', typedValue: REF });
    expect(redo.card.rows).toContainEqual({ label: 'reason', value: { type: 'text', text: args.reason } });
    expect((await fx.owner.query(changes.get, { changeId: redo.changeId }))!.typed).toEqual({ labelKey: 'approvalRef', expected: REF, hideHint: true });
    await expect(fx.owner.mutation(changes.confirm, { changeId: redo.changeId })).rejects.toEqual(refusal('typed_mismatch'));
    await expect(fx.owner.mutation(changes.confirm, { changeId: redo.changeId, typed: 'RD-WRONG' })).rejects.toEqual(refusal('typed_mismatch'));
    expect(await fx.owner.mutation(changes.confirm, { changeId: redo.changeId, typed: REF })).toMatchObject({ status: 'confirmed' });
    const [again] = (await costing(fx.t)).changes!;
    expect(again).toMatchObject({ to: 'average', effectiveAt: JAN, approvalRef: REF });
    expect(again.mergeJobId).not.toBe(jobId);
    expect((await audits(fx.t)).slice(-1)[0]).toMatchObject({ clientKey: `ask-ai:${redo.changeId}`, origin: { via: 'askAi', changeId: redo.changeId } });

  });

  it('undoing a redo needs no typing, and a new card with the same reference is a new edit, not a replay', async () => {
    const fx = await setup();
    const { card: forward } = await confirmForward(fx);
    const { card: undo } = await confirmUndo(fx, forward.changeId);
    const redo = await fx.owner.mutation(changes.prepareUndo, { changeId: undo.changeId });
    await fx.owner.mutation(changes.confirm, { changeId: redo.changeId, typed: REF });

    // Undo that (taking it off again needs no typed value), then a brand-new card with the SAME approval reference is a
    // new edit, not a replay of the first.
    const { card: undoAgain } = await confirmUndo(fx, redo.changeId);
    expect(undoAgain.card.typedLabel).toBeUndefined();
    expect((await costing(fx.t)).changes).toEqual([]);
    const { resolution: fresh } = await confirmForward(fx, { startDate: '2027-02-01' });
    expect(fresh.status).toBe('confirmed');
    expect((await costing(fx.t)).changes).toEqual([expect.objectContaining({ approvalRef: REF, effectiveAt: FEB })]);
    expect(await pendingMerges(fx.t)).toHaveLength(1);
  });

  it('refuses undo once the change has started, and an undo card confirmed after the start runs nothing', async () => {
    const fx = await setup();
    const { card: forward } = await confirmForward(fx);
    // Prepared a minute before the start, confirmed a minute after.
    vi.setSystemTime(JAN - 60_000);
    const undo = await fx.owner.mutation(changes.prepareUndo, { changeId: forward.changeId });
    vi.setSystemTime(JAN + 60_000);
    expect(await fx.owner.mutation(changes.confirm, { changeId: undo.changeId })).toMatchObject({ status: 'stale', refusal: 'window_passed' });
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: forward.changeId })).rejects.toEqual(refusal('window_passed'));
    expect((await costing(fx.t)).changes).toHaveLength(1);
    // The helper refuses on its own too, whoever calls it.
    await expect(fx.t.run(async ctx =>
      await cancelCostMethodChange(ctx, await actorFor(ctx, OWNER.email), { to: 'average', effectiveAt: JAN, approvalRef: REF }, { clientKey: 'test-cancel' })))
      .rejects.toEqual(refusal('STOCK_COSTING_CHANGE_STARTED'));
  });

  it('refuses the undo when the waiting change is no longer the one it made', async () => {
    const fx = await setup();
    const { card: forward } = await confirmForward(fx);
    // Someone took it back by hand and recorded another one.
    await fx.t.run(async ctx => {
      const row = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(row._id, { stockCosting: { ...row.stockCosting!, changes: [{ ...row.stockCosting!.changes![0], approvalRef: 'RD-OTHER' }] } });
    });
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: forward.changeId })).rejects.toEqual(refusal('changed_since'));
  });

  it('keeps a waiting change reachable when the 30-day cutoff falls between prepare and Confirm', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const minute = 60_000;
    vi.setSystemTime(FEB - 30 * DAY_MS - minute);
    const card = await fx.owner.mutation(changes.prepare, { request: { ...request, args: { ...args, startDate: '2027-02-01' } } });
    vi.setSystemTime(FEB - 30 * DAY_MS + minute);
    await fx.owner.mutation(changes.confirm, { changeId: card.changeId, typed: REF });
    const { threadId } = await chat(fx, ['Undo the cost method change']);
    vi.setSystemTime(FEB - 1);
    expect((await fx.owner.query(changes.recent, { paginationOpts: { numItems: 30, cursor: null } })).page).toEqual([]);
    expect(await fx.owner.query(changes.openPastWindow, {})).toMatchObject([{ _id: card.changeId }]);
    expect(await aiRecent(fx.t, threadId)).toMatchObject([{ change_id: card.changeId, undo: 'available' }]);
  });

  it('a start more than 30 days out stays undoable and listed until it starts, then is refused and drops out', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const { card: forward } = await confirmForward(fx, { startDate: '2027-03-01' });
    const { threadId } = await chat(fx, ['Undo the cost method change']);
    const listed = async () => ({
      recent: (await fx.owner.query(changes.recent, { paginationOpts: { numItems: 30, cursor: null } })).page.map(view => view._id),
      older: (await fx.owner.query(changes.openPastWindow, {})).map(view => view._id),
      ai: (await aiRecent(fx.t, threadId)).filter(row => row.change_id === forward.changeId).map(row => row.undo),
    });
    // Newer than 30 days it is in both lists; the page and the AI keep it once (by id).
    expect(await listed()).toEqual({ recent: [forward.changeId], older: [forward.changeId], ai: ['available'] });
    expect((await fx.t.run(async ctx => (await ctx.db.get(forward.changeId))!)).undoUntil).toBe(MAR);
    for (const days of [31, 60]) {
      vi.setSystemTime(NOW + days * DAY_MS);
      // Past the 30-day list, so the page reads it from openPastWindow, and the AI still sees it with its Undo.
      expect(await listed()).toEqual({ recent: [], older: [forward.changeId], ai: ['available'] });
      expect((await fx.owner.query(changes.get, { changeId: forward.changeId }))!.undo).toEqual({ until: MAR });
    }
    // At +60 days the undo card is prepared and confirmed: the change is taken back, and the original leaves the list.
    const { card: undo } = await confirmUndo(fx, forward.changeId);
    expect((await costing(fx.t)).changes).toEqual([]);
    // The undone change leaves the index (its undoUntil cleared); the undo card's own redo is open until the start.
    expect((await fx.t.run(async ctx => (await ctx.db.get(forward.changeId))!)).undoUntil).toBeUndefined();
    // The undo ran 10 days before the start, so its redo limit is inside the 30-day list and needs no index entry.
    expect(await listed()).toEqual({ recent: [undo.changeId], older: [], ai: [] });
    // The undo card keeps its redo open until the start (it is recent, so in the 30-day list); then it closes.
    const undoRow = async () => (await aiRecent(fx.t, threadId)).find(row => row.change_id === undo.changeId)?.undo;
    expect(await undoRow()).toBe('available');
    vi.setSystemTime(MAR + 60_000);
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: undo.changeId })).rejects.toEqual(refusal('window_passed'));
    expect(await undoRow()).toBe('window_passed');
    expect(await fx.owner.query(changes.openPastWindow, {})).toEqual([]);
  });

  it('refuses an undo after a far start, even one prepared while it was open', async () => {
    const fx = await setup();
    const { card: forward } = await confirmForward(fx, { startDate: '2027-03-01' });
    vi.setSystemTime(MAR - 60_000);
    const undo = await fx.owner.mutation(changes.prepareUndo, { changeId: forward.changeId });
    vi.setSystemTime(MAR);
    expect(await fx.owner.mutation(changes.confirm, { changeId: undo.changeId })).toMatchObject({ status: 'stale', refusal: 'window_passed' });
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: forward.changeId })).rejects.toEqual(refusal('window_passed'));
    expect((await costing(fx.t)).changes).toHaveLength(1);
  });

  it('the chat may only use an approval reference the owner wrote in that conversation', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const prepareIn = ({ threadId, messageId }: { threadId: Id<'staffAssistantThreads'>; messageId: Id<'staffAssistantMessages'> }, over: Partial<Args> = {}) =>
      fx.t.mutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request: { ...request, args: { ...args, ...over } } });
    // Not given (only the AI's own message names it), or a different one: refused, so the AI asks instead.
    const silent = await chat(fx, ['Switch us to weighted average from January, the Revenue Department approved it']);
    await expect(prepareIn(silent)).rejects.toEqual(refusal('typed_not_given'));
    const other = await chat(fx, ['Approval reference RD 0702/2569-117, weighted average from January']);
    await expect(prepareIn(other)).rejects.toEqual(refusal('typed_not_given'));
    // Written by the owner (in a sentence, with odd spacing): the card is made, and its typed field gives no hint.
    const given = await chat(fx, ['We got approval', `The reference is  ${REF.replace(' ', '\u00a0')} , weighted average from January`]);
    const card = await prepareIn(given);
    expect((await fx.owner.query(changes.get, { changeId: card.changeId }))!.typed).toEqual({ labelKey: 'approvalRef', expected: REF, hideHint: true });
    // The Tasks menu is the owner typing it themselves, so no conversation is needed there.
    await expect(fx.owner.mutation(changes.prepare, { request })).resolves.toMatchObject({ card: { typedLabel: 'approvalRef' } });
  });

  it('refuses to cancel once the merge job has begun or finished, even before the start date', async () => {
    const fx = await setup();
    await confirmForward(fx);
    // A job that already ran stands in for the change's own one having started (its state is no longer pending).
    const ran = await fx.t.run(async ctx => ctx.scheduler.runAfter(0, internal.commerce.stockValuation.mergeMethod, { cursor: null }));
    await fx.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    await fx.t.run(async ctx => {
      const row = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(row._id, { stockCosting: { ...row.stockCosting!, changes: [{ ...row.stockCosting!.changes![0], mergeJobId: ran }] } });
    });
    expect((await job(fx.t, ran)).state.kind).toBe('success');
    await expect(fx.t.mutation(internal.commerce.stockValuation.cancelMethodChange, { ownerEmail: OWNER.email, to: 'average', effectiveAt: JAN, approvalRef: REF }))
      .rejects.toEqual(refusal('STOCK_COSTING_CHANGE_STARTED'));
    expect((await costing(fx.t)).changes).toHaveLength(1);
  });

  it('the operator can cancel a waiting change, with its merge; a second run is refused', async () => {
    const fx = await setup();
    await fx.t.mutation(internal.commerce.stockValuation.changeMethod, { ownerEmail: OWNER.email, to: 'average', effectiveAt: JAN, approvalRef: REF, reason: args.reason });
    const jobId = (await costing(fx.t)).changes![0].mergeJobId!;
    const cancel = { ownerEmail: OWNER.email, to: 'average' as const, effectiveAt: JAN, approvalRef: ` ${REF} ` };
    await fx.t.mutation(internal.commerce.stockValuation.cancelMethodChange, cancel);
    expect((await costing(fx.t)).changes).toEqual([]);
    expect((await job(fx.t, jobId)).state.kind).toBe('canceled');
    const audit = (await audits(fx.t)).slice(-1)[0]!;
    expect(audit).toMatchObject({ actorLabel: OWNER.email, reasonCode: 'cancelledBeforeStart' });
    expect(audit.origin).toBeUndefined();
    // Nothing waits any more: a second run, or one naming another change, is refused and writes nothing.
    for (const again of [cancel, { ...cancel, approvalRef: 'RD-OTHER' }]) {
      await expect(fx.t.mutation(internal.commerce.stockValuation.cancelMethodChange, again)).rejects.toEqual(refusal('STOCK_COSTING_CHANGE_NOT_PENDING'));
    }
    expect(await audits(fx.t)).toHaveLength(2);
  });

  it('the operator command keeps its own key and writes the same change and audit as the Ask AI card', async () => {
    const cli = await setup();
    await cli.t.mutation(internal.commerce.stockValuation.changeMethod, { ownerEmail: OWNER.email, to: 'average', effectiveAt: JAN, approvalRef: REF, reason: args.reason });
    const ai = await setup();
    await confirmForward(ai);
    const [cliChange, aiChange] = [(await costing(cli.t)).changes![0], (await costing(ai.t)).changes![0]];
    // The same change, but for the merge job's id and the Ask AI origin (only a card has one).
    expect(cliChange.origin).toBeUndefined();
    expect({ ...cliChange, mergeJobId: null, origin: null }).toEqual({ ...aiChange, mergeJobId: null, origin: null });
    expect(await job(cli.t, cliChange.mergeJobId!)).toMatchObject({ scheduledTime: JAN, state: { kind: 'pending' } });
    const [cliAudit, aiAudit] = [(await audits(cli.t))[0], (await audits(ai.t))[0]];
    expect(cliAudit.clientKey).toBe(`stock-costing-change:${REF}:r0`);
    expect(cliAudit.origin).toBeUndefined();
    const same = ({ before, after, actor, actorLabel, reasonText, revisionBefore, revisionAfter }: typeof cliAudit) =>
      ({ before, after, actor, actorLabel, reasonText, revisionBefore, revisionAfter });
    expect(same(cliAudit)).toEqual(same(aiAudit));
  });

  it('the chat may not use a reference the owner only tapped as a quick reply the AI offered', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const threadId = await fx.t.run(async ctx => {
      const id = await ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Cost method', createdAt: NOW, updatedAt: NOW });
      await ctx.db.insert('staffAssistantMessages', { threadId: id, role: 'staff', text: 'Switch to weighted average from January', createdAt: NOW - 2 });
      await ctx.db.insert('staffAssistantMessages', { threadId: id, role: 'assistant', text: 'Which approval reference?', choices: [`Use ${REF}`, 'Another one'], createdAt: NOW - 1 });
      return id;
    });
    const prepareFor = (messageId: Id<'staffAssistantMessages'>) =>
      fx.t.mutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request });
    // The owner taps the chip: stored as theirs, but marked, and it does not count as them writing the reference.
    const tapped = await fx.owner.mutation(api.concierge.staffAssistant.send, { threadId, text: `Use ${REF}` });
    expect((await fx.t.run(async ctx => (await ctx.db.get(tapped.messageId))!)).fromChoice).toBe(true);
    await expect(prepareFor(tapped.messageId)).rejects.toEqual(refusal('typed_not_given'));
    // Written by the owner in their own words, it counts.
    await fx.t.run(async ctx => {
      await ctx.db.insert('staffAssistantMessages', { threadId, role: 'assistant', text: 'Please write the reference from the letter.', createdAt: Date.now() });
      await ctx.db.patch(threadId, { pendingTurn: undefined });
    });
    const written = await fx.owner.mutation(api.concierge.staffAssistant.send, { threadId, text: `It is ${REF}` });
    expect((await fx.t.run(async ctx => (await ctx.db.get(written.messageId))!)).fromChoice).toBeUndefined();
    await expect(prepareFor(written.messageId)).resolves.toMatchObject({ card: { typedLabel: 'approvalRef' } });
  });

  it('the reference must be one the owner wrote whole, in this conversation', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const prepareIn = ({ threadId, messageId }: { threadId: Id<'staffAssistantThreads'>; messageId: Id<'staffAssistantMessages'> }, approvalRef: string) =>
      fx.t.mutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request: { ...request, args: { ...args, approvalRef } } });
    const owner = await chat(fx, [`The Revenue Department approved it, reference ${REF}, weighted average from 1 January`]);
    // A word of the sentence, a cut-off reference and a lone number all appear in it, but none is the owner's reference.
    for (const made of ['approved', 'RD 0702/2569-11', '1', 'RD 0702/2569', '0702']) {
      await expect(prepareIn(owner, made), made).rejects.toEqual(refusal('typed_not_given'));
    }
    // A full stop ending the sentence is not part of it.
    const dotted = await chat(fx, [`ref: ${REF}.`]);
    await expect(prepareIn(dotted, REF)).resolves.toMatchObject({ card: { typedLabel: 'approvalRef' } });
    // Written only in another conversation: refused here.
    const elsewhere = await chat(fx, ['Weighted average from January, please']);
    await expect(prepareIn(elsewhere, REF)).rejects.toEqual(refusal('typed_not_given'));
  });

  it('past 30 days each owner sees only their own open change, unless they ask for everyone', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    await asTestOwner(fx.t, PARTNER);
    const { card: forward } = await confirmForward(fx, { startDate: '2027-03-01' });
    const { threadId: partnerThread } = await chat(fx, ['What changed?'], PARTNER);
    const { threadId: ownerThread } = await chat(fx, ['What changed?']);
    vi.setSystemTime(NOW + 31 * DAY_MS);
    expect((await aiRecent(fx.t, ownerThread)).map(row => [row.change_id, row.by])).toEqual([[forward.changeId, 'you']]);
    expect(await aiRecent(fx.t, partnerThread)).toEqual([]);
    const everyone = await aiRecent(fx.t, partnerThread, true);
    expect(everyone.map(row => row.change_id)).toEqual([forward.changeId]);
    expect(everyone[0].by).not.toBe('you');
    expect(JSON.stringify(everyone)).not.toContain(OWNER.email);
    // Any owner may undo it (the shared rule), so the partner's list offers it too.
    expect(everyone[0].undo).toBe('available');
  });

  it('20 redos left open never hide the waiting change past 30 days', async () => {
    const fx = await setup();
    const { card: forward } = await confirmForward(fx, { startDate: '2027-03-01' });
    // Twenty old undo cards whose redo stays open until far starts, all with earlier limits than the waiting change.
    await fx.t.run(async ctx => {
      const row = (await ctx.db.get(forward.changeId))!;
      for (let index = 0; index < 20; index++) {
        const { _id, _creationTime, ...copy } = row;
        void _id; void _creationTime;
        await ctx.db.insert('staffTaskChanges', { ...copy, createdAt: NOW - DAY_MS, undoUntil: MAR - 1 - index, undoPutsBack: true });
      }
    });
    vi.setSystemTime(NOW + 31 * DAY_MS);
    const older = (await fx.owner.query(changes.openPastWindow, {})).map(view => view._id);
    expect(older).toContain(forward.changeId);
    expect(older).toHaveLength(21);
  });

  it('a change a day short of the 30-day mark is in both lists, and listed once on the page and by the AI', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const { card: forward } = await confirmForward(fx, { startDate: '2027-03-01' });
    const { threadId } = await chat(fx, ['What changed?']);
    for (const at of [NOW + 30 * DAY_MS, NOW + 30 * DAY_MS + 1]) {
      vi.setSystemTime(at);
      const recent = (await fx.owner.query(changes.recent, { paginationOpts: { numItems: 30, cursor: null } })).page.map(view => view._id);
      const older = (await fx.owner.query(changes.openPastWindow, {})).map(view => view._id);
      expect(older).toEqual([forward.changeId]);
      expect(recent).toEqual(at === NOW + 30 * DAY_MS ? [forward.changeId] : []);
      expect((await aiRecent(fx.t, threadId)).filter(row => row.change_id === forward.changeId)).toHaveLength(1);
    }
  });

  it('an operator cancel of an Ask AI change closes its Undo', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const { card: forward } = await confirmForward(fx, { startDate: '2027-03-01' });
    const { threadId } = await chat(fx, ['Undo the cost method change']);
    await fx.t.mutation(internal.commerce.stockValuation.cancelMethodChange, { ownerEmail: OWNER.email, to: 'average', effectiveAt: MAR, approvalRef: REF });
    expect((await costing(fx.t)).changes).toEqual([]);
    const row = await fx.t.run(async ctx => (await ctx.db.get(forward.changeId))!);
    expect(row.undoUntil).toBeUndefined();
    expect(row.undo).toMatchObject({ until: NOW });
    // The page, the AI and the server all stop offering it.
    expect((await fx.owner.query(changes.get, { changeId: forward.changeId }))!.undo).toEqual({ until: NOW });
    expect(await fx.owner.query(changes.openPastWindow, {})).toEqual([]);
    expect((await aiRecent(fx.t, threadId)).find(row => row.change_id === forward.changeId)?.undo).toBe('window_passed');
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: forward.changeId })).rejects.toEqual(refusal('window_passed'));
  });

  it('the operator can record the same reference again after a cancel, and a repeated record is refused, never doubled', async () => {
    const fx = await setup();
    const record = { ownerEmail: OWNER.email, to: 'average' as const, effectiveAt: JAN, approvalRef: REF, reason: args.reason };
    await fx.t.mutation(internal.commerce.stockValuation.changeMethod, record);
    // The same command run again (a retry after it recorded): refused as already waiting, nothing doubled.
    await expect(fx.t.mutation(internal.commerce.stockValuation.changeMethod, record)).rejects.toEqual(refusal('STOCK_COSTING_CHANGE_PENDING'));
    expect((await costing(fx.t)).changes).toHaveLength(1);
    await fx.t.mutation(internal.commerce.stockValuation.cancelMethodChange, { ownerEmail: OWNER.email, to: 'average', effectiveAt: JAN, approvalRef: REF });
    await fx.t.mutation(internal.commerce.stockValuation.changeMethod, record);
    expect((await costing(fx.t)).changes).toEqual([expect.objectContaining({ approvalRef: REF, effectiveAt: JAN })]);
    expect(await pendingMerges(fx.t)).toHaveLength(1);
    expect((await audits(fx.t)).map(audit => audit.clientKey)).toEqual([
      `stock-costing-change:${REF}:r0`, expect.stringMatching(/^stock-costing-cancel:/), `stock-costing-change:${REF}:r2`,
    ]);
    // With the clock frozen, a second cancellation must not replay the previous cancellation's receipt.
    await fx.t.mutation(internal.commerce.stockValuation.cancelMethodChange, { ownerEmail: OWNER.email, to: 'average', effectiveAt: JAN, approvalRef: REF });
    expect((await costing(fx.t)).changes).toEqual([]);
    expect(await pendingMerges(fx.t)).toEqual([]);
    expect(await audits(fx.t)).toHaveLength(4);
    // Too far ahead for the operator too.
    await expect(fx.t.mutation(internal.commerce.stockValuation.changeMethod, { ...record, effectiveAt: resortMidnight('2099-01-01'), approvalRef: 'RD-2099' }))
      .rejects.toEqual(refusal('INVALID_EFFECTIVE_DATE'));
  });
});

describe('Ask AI: which cost method are we on', () => {
  const ask = async (fx: Awaited<ReturnType<typeof setup>>) => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const { threadId } = await chat(fx, ['Which cost method are we on?']);
    return JSON.parse(await fx.t.query(internal.concierge.staffAssistantTurn.readTool, { threadId, name: 'check_cost_method', args: {} })) as Record<string, unknown>;
  };

  it('gives the method, since when and the waiting change, never the approval reference', async () => {
    const notStarted = await setup({ started: false });
    expect(await ask(notStarted)).toEqual({ valuation_started: false });

    const fx = await setup();
    expect(await ask(fx)).toEqual({ valuation_started: true, method: 'fifo', since: '2026-12-20', waiting_change: null });
    await confirmForward(fx);
    const waiting = await ask(fx);
    expect(waiting).toEqual({ valuation_started: true, method: 'fifo', since: '2026-12-20', waiting_change: { to: 'average', starts_on: '2027-01-01' } });
    expect(JSON.stringify(waiting)).not.toContain(REF);
    // Once it starts it is the method in use, since that day.
    vi.setSystemTime(JAN + 1000);
    expect(await ask(fx)).toEqual({ valuation_started: true, method: 'average', since: '2027-01-01', waiting_change: null });
  });
});
