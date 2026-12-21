// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { cancelCostMethodChange } from './commerce/model';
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
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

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
    await expect(manager.mutation(changes.prepare, { request })).rejects.toBeDefined();
  });

  it('records the change as the real owner, via Ask AI, with its merge scheduled and the job id kept', async () => {
    const fx = await setup();
    const { card, resolution } = await confirmForward(fx);
    expect(resolution).toEqual({ status: 'confirmed', result: { rows: [{ label: 'costChange', value: { type: 'state', on: true } }] } });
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
    expect(undo.card.rows[0]).toEqual({ label: 'costMethod', before: { type: 'method', method: 'average' }, value: { type: 'method', method: 'fifo' } });
    expect(undo.card.typedLabel).toBeUndefined();
    expect(resolution).toEqual({ status: 'confirmed', result: { rows: [{ label: 'costChange', value: { type: 'state', on: false } }] } });
    expect((await costing(fx.t)).changes).toEqual([]);
    expect((await job(fx.t, jobId)).state.kind).toBe('canceled');
    expect(await pendingMerges(fx.t)).toEqual([]);
    const cancelAudit = (await audits(fx.t)).slice(-1)[0]!;
    expect(cancelAudit).toMatchObject({
      actorLabel: OWNER.email, clientKey: `ask-ai:${undo.changeId}`, origin: { via: 'askAi', changeId: undo.changeId },
      reasonText: REF,
      before: { stockCosting: expect.objectContaining({ changes: 1, changeTo: 'average' }) },
      after: { stockCosting: expect.objectContaining({ changes: 0, changeTo: null }) },
    });
    expect((await history(fx)).page[0].fact).toEqual({ key: 'valuationMethodChangeCancelled', args: { method: 'average', date: JAN } });

    // Redo (the undo of the undo) puts the same change back with a new merge.
    const { card: redo } = await confirmUndo(fx, undo.changeId);
    const [again] = (await costing(fx.t)).changes!;
    expect(again).toMatchObject({ to: 'average', effectiveAt: JAN, approvalRef: REF });
    expect(again.mergeJobId).not.toBe(jobId);
    expect((await audits(fx.t)).slice(-1)[0]).toMatchObject({ clientKey: `ask-ai:${redo.changeId}`, origin: { via: 'askAi', changeId: redo.changeId } });

    // Undo that, then a brand-new card with the SAME approval reference is a new edit, not a replay of the first.
    await confirmUndo(fx, redo.changeId);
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
