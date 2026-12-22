// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { requireStaff } from './auth/model';
import { outcomeNote } from './concierge/staffTasks/engine';
import { readOnlyCtx } from './concierge/staffTasks/task';
import { resumeWaitingEmail } from './concierge/staffTasks/tasks/resumeWaitingEmail';
import { createHarness } from './testing/harness';
import { asTestOwner } from './testing/staff.test-support';
import type schema from './schema';
import { RUN_STALL_MS } from './shared/staffTasks';

type T = TestConvex<typeof schema>;
const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const RESORT = 'hello@inbound.example.com';
const request = { kind: 'resume_waiting_email', args: {} } as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '1');
  vi.stubEnv('EMAIL_CHANNEL_ADDRESSES', RESORT);
  vi.stubEnv('RESEND_API_KEY', 're_test_dummy');
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

type Row = Partial<Doc<'staffChannelInbound'>>;
/** Due email rows by default; `at` orders them on the resume index (older first). */
const insertRows = (t: T, count: number, row: Row = {}, at = (i: number) => Date.now() - 60_000 + i) => t.run(async ctx => {
  const ids: Id<'staffChannelInbound'>[] = [];
  for (let i = 0; i < count; i++) {
    ids.push(await ctx.db.insert('staffChannelInbound', {
      channel: 'email', providerKey: `${row.channel ?? 'email'}-${row.status ?? 'pending'}-${ids.length}-${Math.random()}`, accountAddress: RESORT,
      status: 'pending', attempts: 0, nextAttemptAt: at(i), createdAt: Date.now(), updatedAt: Date.now(), ...row,
    }));
  }
  return ids;
});

/** Rows that never count: an SMS row, a leased row, and one not yet due. */
async function insertDistractors(t: T) {
  await insertRows(t, 1, { channel: 'sms' }, () => Date.now() - 1);
  await insertRows(t, 1, { leaseExpiresAt: Date.now() + 60_000 }, () => Date.now() - 1);
  await insertRows(t, 1, {}, () => Date.now() + 60_000);
}

const jobs = (t: T, name: string) => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect())
  .filter(job => job.name.includes(name) && job.state.kind === 'pending'));
const kicked = async (t: T) => (await jobs(t, 'fetchEmail')).map(job => (job.args[0] as { inboundId: string }).inboundId);
const startTimes = (list: { scheduledTime: number }[]) => list.map(job => job.scheduledTime).sort((a, b) => a - b);
/** Resend allows 10 requests a second for the whole team: a resume starts at most 4 fetches in any one second. */
const expectAtMostFourPerSecond = (times: number[]) => {
  for (let i = 0; i + 4 < times.length; i++) expect(times[i + 4] - times[i]).toBeGreaterThanOrEqual(1000);
};
const change = (t: T, id: Id<'staffTaskChanges'>) => t.run(async ctx => (await ctx.db.get(id))!);
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });

describe('Ask AI pilot: resume waiting email', () => {
  it('counts the emails a resume would restart, bounded at 500+', async () => {
    const t = createHarness(convexTest);
    const owner = await asTestOwner(t, OWNER);
    await insertRows(t, 3, {}, i => Date.now() - 60_000 + i);
    await insertDistractors(t);
    const first = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    expect(first.card.rows[0]).toEqual({ label: 'waitingEmails', value: { type: 'count', count: 3 } });
    await insertRows(t, 498, {}, i => Date.now() - 50_000 + i);
    const second = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    expect(second.card.rows[0]).toEqual({ label: 'waitingEmails', value: { type: 'count', count: 500, atLeast: true } });
    expect(await kicked(t)).toEqual([]);
  });

  it('refuses while inbound email is off or maintenance is on, at prepare and at Confirm', async () => {
    const t = createHarness(convexTest);
    const owner = await asTestOwner(t, OWNER);
    await insertRows(t, 2);
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '');
    await expect(owner.mutation(api.concierge.staffTasks.changes.prepare, { request })).rejects.toEqual(refusal('inbound_off'));
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '1');
    vi.stubEnv('ARCH_RESET_PAUSED', '1');
    await expect(owner.run(async ctx => await resumeWaitingEmail.preview(readOnlyCtx(ctx), await requireStaff(ctx, 'manageTeam'), {}))).rejects.toEqual(refusal('maintenance_on'));
    await expect(owner.mutation(api.concierge.staffTasks.changes.prepare, { request })).rejects.toThrow(/maintenance/);
    vi.stubEnv('ARCH_RESET_PAUSED', '');
    // Prepared while ready; inbound goes off before Confirm: stale, nothing kicked.
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '');
    expect(await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId })).toEqual({ status: 'stale', refusal: 'inbound_off' });
    expect(await kicked(t)).toEqual([]);
  });

  it('resumes 120 waiting emails in 3 batches of at most 50, kicking each row once', async () => {
    const t = createHarness(convexTest);
    const owner = await asTestOwner(t, OWNER);
    const ids = await insertRows(t, 120);
    await insertDistractors(t);
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    expect(await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId })).toEqual({ status: 'running', result: { rows: [{ label: 'resumedEmails', value: { type: 'count', count: 50 } }] } });
    expect(await change(t, changeId)).toMatchObject({ status: 'running', progress: { step: 1, rows: [{ value: { count: 50 } }] } });
    expect(outcomeNote(await change(t, changeId), Date.now())).toMatch(/^The owner confirmed this change and it is still running \(so far: resumedEmails 50\)/);
    const batches = [(await kicked(t)).length];
    for (let step = 1; step <= 2; step++) {
      const pending = await jobs(t, 'continueResume');
      expect(pending.map(job => job.args[0])).toEqual([{ changeId, step }]);
      // Run the continuation by hand with the scheduled args, then replay the same step: a repeat does nothing.
      await t.run(async ctx => { await ctx.scheduler.cancel(pending[0]._id); });
      const before = (await kicked(t)).length;
      await t.mutation(internal.concierge.staffTasks.tasks.resumeWaitingEmail.continueResume, { changeId, step });
      const after = (await kicked(t)).length;
      await t.mutation(internal.concierge.staffTasks.tasks.resumeWaitingEmail.continueResume, { changeId, step });
      expect((await kicked(t)).length).toBe(after);
      batches.push(after - before);
    }
    expect(batches).toEqual([50, 50, 20]);
    const all = await kicked(t);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...ids].sort());
    expect(await change(t, changeId)).toMatchObject({ status: 'confirmed', result: { rows: [{ label: 'resumedEmails', value: { type: 'count', count: 120 } }] }, outcome: { kind: 'confirmed' } });
    expect(await jobs(t, 'continueResume')).toEqual([]);
  });

  it('spaces each page\'s fetches 250 ms apart and starts the next page 10 s after its last fetch', async () => {
    const t = createHarness(convexTest);
    const owner = await asTestOwner(t, OWNER);
    await insertRows(t, 120);
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId });
    const firstJobs = await jobs(t, 'fetchEmail');
    const first = startTimes(firstJobs);
    expect(first).toHaveLength(50);
    expect(first[0]).toBe(Date.now());
    expectAtMostFourPerSecond(first);
    const [next] = await jobs(t, 'continueResume');
    expect(next.scheduledTime).toBe(first[first.length - 1] + 250 + 10_000);
    expect(next.scheduledTime - Date.now()).toBeLessThan(RUN_STALL_MS / 10);
    // The next page runs at its time; its fetches start then, spaced the same way.
    vi.setSystemTime(next.scheduledTime);
    await t.run(async ctx => { await ctx.scheduler.cancel(next._id); });
    await t.mutation(internal.concierge.staffTasks.tasks.resumeWaitingEmail.continueResume, { changeId, step: 1 });
    const seen = new Set(firstJobs.map(job => job._id));
    const second = startTimes((await jobs(t, 'fetchEmail')).filter(job => !seen.has(job._id)));
    expect(second).toHaveLength(50);
    expect(second[0]).toBe(next.scheduledTime);
    expectAtMostFourPerSecond([...first, ...second]);
  });

  it('fails a resume whose continuation arrives after it stalled, and ignores another task\'s change', async () => {
    const t = createHarness(convexTest);
    const owner = await asTestOwner(t, OWNER);
    await insertRows(t, 120);
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId });
    const [next] = await jobs(t, 'continueResume');
    await t.run(async ctx => { await ctx.scheduler.cancel(next._id); });
    // A change of another kind at the same step: the continuation leaves it alone.
    await t.run(ctx => ctx.db.patch(changeId, { kind: 'set_discount_limit' }));
    await t.mutation(internal.concierge.staffTasks.tasks.resumeWaitingEmail.continueResume, { changeId, step: 1 });
    expect(await change(t, changeId)).toMatchObject({ status: 'running', progress: { step: 1 } });
    await t.run(ctx => ctx.db.patch(changeId, { kind: 'resume_waiting_email' }));
    // No progress for RUN_STALL_MS: the late step stores the failure the card already showed, and kicks nothing.
    vi.setSystemTime(Date.now() + RUN_STALL_MS);
    const before = (await kicked(t)).length;
    await t.mutation(internal.concierge.staffTasks.tasks.resumeWaitingEmail.continueResume, { changeId, step: 1 });
    expect(await change(t, changeId)).toMatchObject({ status: 'failed', refusal: 'stalled', outcome: { kind: 'failed', reason: 'stalled' } });
    expect((await kicked(t)).length).toBe(before);
    expect(await jobs(t, 'continueResume')).toEqual([]);
  });

  it('retries a failed fetch after its backoff plus up to 50% jitter, never later than 30 minutes', async () => {
    const t = createHarness(convexTest);
    const delayFor = async (attempts: number, draw: number) => {
      vi.spyOn(Math, 'random').mockReturnValue(draw);
      const [inboundId] = await insertRows(t, 1, { attempts });
      await t.mutation(internal.messaging.staffInbox.inboundFailed, { inboundId, retryable: true, error: 'Too many requests' });
      return (await t.run(async ctx => (await ctx.db.get(inboundId))!)).nextAttemptAt! - Date.now();
    };
    expect([await delayFor(1, 0), await delayFor(1, 0.5), await delayFor(1, 0.9)]).toEqual([15_000, 18_750, 21_750]);
    // 16 minutes of backoff plus 45% jitter is 23.2 minutes; 64 minutes is cut to the 30-minute ceiling, jitter or not.
    expect(await delayFor(4, 0.9)).toBe(1_392_000);
    expect([await delayFor(5, 0), await delayFor(5, 0.9)]).toEqual([30 * 60_000, 30 * 60_000]);
  });

  it('finishes through the scheduler, and fails the change if inbound email goes off mid-run', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 400 })));
    const t = createHarness(convexTest);
    const owner = await asTestOwner(t, OWNER);
    await insertRows(t, 70);
    const first = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId: first.changeId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await change(t, first.changeId)).toMatchObject({ status: 'confirmed', result: { rows: [{ value: { count: 70 } }] } });

    await insertRows(t, 70);
    const second = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    expect(await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId: second.changeId })).toMatchObject({ status: 'running' });
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '');
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const failed = await change(t, second.changeId);
    expect(failed).toMatchObject({ status: 'failed', refusal: 'inbound_off', outcome: { kind: 'failed', reason: 'inbound_off' }, progress: { rows: [{ value: { count: 50 } }] } });
    expect(outcomeNote(failed, Date.now())).toMatch(/^The change stopped before it finished \(inbound_off\); part of it may have run/);
  });

  it('gives the same result as the operator command on the same rows', async () => {
    const seed = async () => {
      const t = createHarness(convexTest);
      const owner = await asTestOwner(t, OWNER);
      await insertRows(t, 37);
      await insertDistractors(t);
      return { t, owner };
    };
    const cli = await seed();
    const cliResumed = await cli.t.mutation(internal.messaging.staffInbox.resumePendingEmail, {});
    const task = await seed();
    const { changeId } = await task.owner.mutation(api.concierge.staffTasks.changes.prepare, { request });
    const confirmed = await task.owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId });
    expect(cliResumed).toBe(37);
    expect(confirmed).toEqual({ status: 'confirmed', result: { rows: [{ label: 'resumedEmails', value: { type: 'count', count: cliResumed } }] } });
    const kickedDueTimes = async (t: T) => t.run(async ctx => {
      const ids = (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name.includes('fetchEmail')).map(job => (job.args[0] as { inboundId: Id<'staffChannelInbound'> }).inboundId);
      return (await Promise.all(ids.map(id => ctx.db.get(id)))).map(row => row!.nextAttemptAt).sort();
    });
    expect(await kickedDueTimes(task.t)).toEqual(await kickedDueTimes(cli.t));
    // The CLI keeps its single bounded batch and returns 0 while inbound is off.
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '');
    expect(await cli.t.mutation(internal.messaging.staffInbox.resumePendingEmail, {})).toBe(0);
  });
});

describe('Ask AI: how many emails are waiting', () => {
  const ask = async (t: T, who = OWNER) => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const threadId = await t.run(ctx => ctx.db.insert('staffAssistantThreads', { tokenIdentifier: who.tokenIdentifier, email: who.email, title: 'Email', createdAt: Date.now(), updatedAt: Date.now() }));
    return await t.query(internal.concierge.staffAssistantTurn.readTool, { threadId, name: 'check_waiting_email', args: {} });
  };

  it('gives counts, the reason and the oldest age, never an address or anything from the email', async () => {
    const t = createHarness(convexTest);
    await asTestOwner(t, OWNER);
    expect(JSON.parse(await ask(t))).toEqual({ waiting: 0, failed_before: 0, inbound_email_on: true, maintenance_on: false });

    await insertRows(t, 1, { createdAt: Date.now() - 5 * 3_600_000, attempts: 2, error: 'secret fetch error from guest@example.org' });
    await insertRows(t, 2);
    await insertDistractors(t);
    const answer = await ask(t);
    expect(JSON.parse(answer)).toMatchObject({ waiting: 3, oldest_waiting_hours: 5, failed_before: 1, inbound_email_on: true });
    expect(answer).not.toContain('@');
    expect(answer).not.toContain('secret');

    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '');
    expect(JSON.parse(await ask(t))).toMatchObject({ inbound_email_on: false, why: 'Inbound email is turned off, so new mail is held.' });
    expect(await kicked(t)).toEqual([]);
  });

  it('is refused for a person without Ask AI access', async () => {
    const t = createHarness(convexTest);
    await asTestOwner(t, OWNER);
    await expect(ask(t, { ...OWNER, tokenIdentifier: 'issuer|stranger', email: 'stranger@example.com' })).rejects.toEqual(refusal('not_authorized'));
  });
});
