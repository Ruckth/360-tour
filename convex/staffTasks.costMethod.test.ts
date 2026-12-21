// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { cancelCostMethodChange, changeCostMethod } from './commerce/model';
import { canRunTask } from './concierge/staffTasks/registry';
import { changeCostMethodTask } from './concierge/staffTasks/tasks/changeCostMethod';
import { resolveCommerceSettings } from './commerce/validators';
import { staffCapabilities, type StaffActor } from './auth/model';
import { createHarness } from './testing/harness';
import { asTestOwner } from './testing/staff.test-support';
import type schema from './schema';
import { resortMidnight } from './shared/time';

/*
 * Ask AI's third job: change the stock cost method from the 1st of a future month, with Undo until it starts. The work is
 * commerce's own helper (the operator command uses it too), run as the real owner, keyed ask-ai:<changeId>.
 */

type T = TestConvex<typeof schema>;
const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
// Resort noon on 21 Dec 2026; the next month starts at resort midnight on 1 Jan 2027.
const NOW = Date.UTC(2026, 11, 21, 5);
const JAN = resortMidnight('2027-01-01');
const FEB = resortMidnight('2027-02-01');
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

/** An owner chat whose newest staff messages are `texts`, with a turn answering the last one (the AI's tools run then). */
async function chat(fx: Awaited<ReturnType<typeof setup>>, texts: string[]) {
  return await fx.t.run(async ctx => {
    const threadId = await ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Cost method', createdAt: NOW, updatedAt: NOW });
    let messageId: Id<'staffAssistantMessages'> | undefined;
    for (const [index, text] of texts.entries()) {
      messageId = await ctx.db.insert('staffAssistantMessages', { threadId, role: 'staff', text, createdAt: NOW + index });
    }
    await ctx.db.insert('staffAssistantMessages', { threadId, role: 'assistant', text: `The reference is ${REF}, right?`, createdAt: NOW + texts.length });
    await ctx.db.patch(threadId, { pendingTurn: { messageId: messageId!, startedAt: Date.now() } });
    return { threadId, messageId: messageId! };
  });
}

const DAY = 86_400_000;
/** What list_recent_changes tells the AI, parsed. */
const aiRecent = async (t: T, threadId: Id<'staffAssistantThreads'>) =>
  (JSON.parse(await t.query(internal.concierge.staffAssistantTurn.recentChanges, { threadId })) as { changes: { change_id: string; undo: string }[] }).changes;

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
    await expect(fx.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'manager@example.com')).unique())!;
      const actor: StaffActor = {
        email: grant.email, tokenIdentifier: 'issuer|manager', grantId: grant._id, role: 'manager', companyScope: true,
        branchIds: [], capabilities: staffCapabilities('owner'), pendingInvitation: null,
      };
      return await changeCostMethod(ctx, actor, { to: 'average', effectiveAt: JAN, approvalRef: REF, reason: 'x' }, { clientKey: 'test' });
    })).rejects.toEqual(refusal('STOCK_FORBIDDEN'));
    expect(await pendingMerges(fx.t)).toEqual([]);
  });

  it('records the change as the real owner, via Ask AI, with its merge scheduled and the job id kept', async () => {
    const fx = await setup();
    const { card, resolution } = await confirmForward(fx);
    expect(resolution).toEqual({ status: 'confirmed', result: { rows: [{ label: 'costChange', value: { type: 'state', on: true } }] } });
    // Confirm re-checks the method in effect before the change too, so one recorded in between makes the card stale.
    const stored = await fx.t.run(async ctx => (await ctx.db.get(card.changeId))!);
    expect(stored.expect).toEqual({ from: 'fifo', to: 'average', effectiveAt: JAN });
    expect(stored.undoUntil).toBe(JAN);
    const [recorded] = (await costing(fx.t)).changes!;
    expect(recorded).toMatchObject({ from: 'fifo', to: 'average', effectiveAt: JAN, approvalRef: REF, reason: args.reason, by: OWNER.email });
    expect(await job(fx.t, recorded.mergeJobId!)).toMatchObject({ name: expect.stringContaining('mergeMethod'), scheduledTime: JAN, state: { kind: 'pending' } });
    const [audit] = await audits(fx.t);
    expect(audit).toMatchObject({
      actor: OWNER.tokenIdentifier, actorLabel: OWNER.email, clientKey: `ask-ai:${card.changeId}`,
      origin: { via: 'askAi', changeId: card.changeId },
      after: { stockCosting: expect.objectContaining({ changes: 1, changeTo: 'average', changeEffectiveAt: JAN }) },
    });
    expect((await history(fx)).page.map(entry => entry.fact)).toEqual([{ key: 'valuationMethodChanged', args: { method: 'average', date: JAN } }]);
  });

  it('undo before the date takes the change back and cancels its merge; a redo, or a new card with the same reference, records it again', async () => {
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

    // Redo (the undo of the undo) puts the same change back with a new merge, after the reference is typed again.
    const redo = await fx.owner.mutation(changes.prepareUndo, { changeId: undo.changeId });
    expect(redo.card).toMatchObject({ typedLabel: 'approvalRef', typedValue: REF });
    expect((await fx.owner.query(changes.get, { changeId: redo.changeId }))!.typed).toEqual({ labelKey: 'approvalRef', expected: REF, hideHint: true });
    await expect(fx.owner.mutation(changes.confirm, { changeId: redo.changeId })).rejects.toEqual(refusal('typed_mismatch'));
    await expect(fx.owner.mutation(changes.confirm, { changeId: redo.changeId, typed: 'RD-WRONG' })).rejects.toEqual(refusal('typed_mismatch'));
    expect(await fx.owner.mutation(changes.confirm, { changeId: redo.changeId, typed: REF })).toMatchObject({ status: 'confirmed' });
    const [again] = (await costing(fx.t)).changes!;
    expect(again).toMatchObject({ to: 'average', effectiveAt: JAN, approvalRef: REF });
    expect(again.mergeJobId).not.toBe(jobId);
    expect((await audits(fx.t)).slice(-1)[0]).toMatchObject({ clientKey: `ask-ai:${redo.changeId}`, origin: { via: 'askAi', changeId: redo.changeId } });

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
    await expect(fx.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', OWNER.email)).unique())!;
      const actor: StaffActor = {
        email: grant.email, tokenIdentifier: OWNER.tokenIdentifier, grantId: grant._id, role: 'owner', companyScope: true,
        branchIds: [], capabilities: staffCapabilities('owner'), pendingInvitation: null,
      };
      return await cancelCostMethodChange(ctx, actor, { to: 'average', effectiveAt: JAN, approvalRef: REF }, { clientKey: 'test-cancel' });
    })).rejects.toEqual(refusal('STOCK_COSTING_CHANGE_STARTED'));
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

  it('a start more than 30 days out stays undoable and listed until it starts, then is refused and drops out', async () => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const fx = await setup();
    const MAR = resortMidnight('2027-03-01');
    const { card: forward } = await confirmForward(fx, { startDate: '2027-03-01' });
    const { threadId } = await chat(fx, ['Undo the cost method change']);
    const listed = async () => ({
      recent: (await fx.owner.query(changes.recent, { paginationOpts: { numItems: 30, cursor: null } })).page.map(view => view._id),
      older: (await fx.owner.query(changes.openPastWindow, {})).map(view => view._id),
      ai: (await aiRecent(fx.t, threadId)).filter(row => row.change_id === forward.changeId).map(row => row.undo),
    });
    expect(await listed()).toEqual({ recent: [forward.changeId], older: [], ai: ['available'] });
    for (const days of [31, 60]) {
      vi.setSystemTime(NOW + days * DAY);
      // Past the 30-day list, so the page reads it from openPastWindow, and the AI still sees it with its Undo.
      expect(await listed()).toEqual({ recent: [], older: [forward.changeId], ai: ['available'] });
      expect((await fx.owner.query(changes.get, { changeId: forward.changeId }))!.undo).toEqual({ until: MAR });
    }
    // At +60 days the undo card is prepared and confirmed: the change is taken back, and the original leaves the list.
    const { card: undo } = await confirmUndo(fx, forward.changeId);
    expect((await costing(fx.t)).changes).toEqual([]);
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
    const MAR = resortMidnight('2027-03-01');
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
    expect({ ...cliChange, mergeJobId: null }).toEqual({ ...aiChange, mergeJobId: null });
    expect(await job(cli.t, cliChange.mergeJobId!)).toMatchObject({ scheduledTime: JAN, state: { kind: 'pending' } });
    const [cliAudit, aiAudit] = [(await audits(cli.t))[0], (await audits(ai.t))[0]];
    expect(cliAudit.clientKey).toBe(`stock-costing-change:${REF}`);
    expect(cliAudit.origin).toBeUndefined();
    const same = ({ before, after, actor, actorLabel, reasonText, revisionBefore, revisionAfter }: typeof cliAudit) =>
      ({ before, after, actor, actorLabel, reasonText, revisionBefore, revisionAfter });
    expect(same(cliAudit)).toEqual(same(aiAudit));
  });
});
