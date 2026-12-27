// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createHarness } from './testing/harness';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

/* Ask AI task: invite a teammate, with Undo and redo. */

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };
const changes = api.concierge.staffTasks.changes;
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });
const NOW = Date.UTC(2026, 11, 21, 5);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const branchId = await t.run(ctx => seedTestBranch(ctx));
  return { t, owner, branchId };
}
type Fx = Awaited<ReturnType<typeof setup>>;

async function confirmed(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  expect(await fx.owner.mutation(changes.confirm, { changeId })).toMatchObject({ status: 'confirmed' });
}

async function undo(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  const card = await fx.owner.mutation(changes.prepareUndo, { changeId });
  await confirmed(fx, card.changeId);
  return card;
}

const asManager = async (fx: Fx) => {
  await fx.t.run(ctx => ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [fx.branchId], createdAt: NOW, updatedAt: NOW, updatedByEmail: 'system:test' }));
  return { ...fx, owner: fx.t.withIdentity(MANAGER) as Fx['owner'] };
};

// ---------- Invite ----------

type Invite = Partial<{ email: string; role: 'manager' | 'cashier'; branch_ids: Id<'branches'>[] }>;
const invite = (fx: Fx, over: Invite = {}) => fx.owner.mutation(changes.prepare, {
  request: { kind: 'invite_teammate', args: { email: 'Narin@Example.com ', role: 'cashier', branch_ids: [fx.branchId], ...over } },
});
const grantFor = (fx: Fx, email = 'narin@example.com') => fx.t.run(ctx => ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', email)).unique());
const scheduled = (fx: Fx) => fx.t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).length);

describe('Ask AI: invite a teammate', () => {
  it('shows who, the role and the branches, saves on Confirm and sends nothing', async () => {
    const fx = await setup();
    const card = await invite(fx);
    expect(card.card.rows).toEqual([
      { label: 'teamEmail', value: { type: 'text', text: 'narin@example.com' } },
      { label: 'teamName', value: { type: 'choice', choice: 'nameAtSignIn' } },
      { label: 'teamRole', value: { type: 'choice', choice: 'roleCashier' } },
      { label: 'teamBranches', value: { type: 'text', text: expect.any(String) } },
      { label: 'inviteEmailSent', value: { type: 'choice', choice: 'noEmailSent' } },
      { label: 'inviteDays', value: { type: 'count', count: 14 } },
    ]);
    expect(await grantFor(fx)).toBeNull();
    const before = await scheduled(fx);
    await confirmed(fx, card.changeId);
    expect(await grantFor(fx)).toMatchObject({ role: 'cashier', branchIds: [fx.branchId], inviteExpiresAt: NOW + 14 * 86_400_000 });
    // Nothing is queued: no mail, no sign-in provider call.
    expect(await scheduled(fx)).toBe(before);
  });

  it('takes the invitation back with Undo, and redo invites again', async () => {
    const fx = await setup();
    const card = await invite(fx);
    await confirmed(fx, card.changeId);
    const undone = await undo(fx, card.changeId);
    expect(await grantFor(fx)).toBeNull();
    await undo(fx, undone.changeId);
    expect(await grantFor(fx)).toMatchObject({ role: 'cashier' });
  });

  it('refuses Undo once the person signed in or the invitation changed', async () => {
    const fx = await setup();
    const card = await invite(fx);
    await confirmed(fx, card.changeId);
    const grant = (await grantFor(fx))!;
    await fx.owner.mutation(api.auth.staffAccess.updateInvitation, { grantId: grant._id, expectedRevision: grant.revision ?? 0, action: 'resend' });
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));
    await fx.t.run(ctx => ctx.db.patch(grant._id, { revision: grant.revision, tokenIdentifier: 'issuer|narin' }));
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));
  });

  it('says what stops it: already invited, already on the team, an owner, a former Visit team member', async () => {
    const fx = await setup();
    const card = await invite(fx);
    await confirmed(fx, card.changeId);
    await expect(invite(fx, { role: 'manager' })).rejects.toEqual(refusal('team_already_invited'));
    await fx.t.run(async ctx => ctx.db.patch((await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'narin@example.com')).unique())!._id, { tokenIdentifier: 'issuer|narin' }));
    await expect(invite(fx)).rejects.toEqual(refusal('team_already_member'));
    await expect(invite(fx, { email: OWNER.email })).rejects.toEqual(refusal('team_owner'));
    await fx.t.run(ctx => ctx.db.insert('recordChanges', { entityType: 'visitTeam', entityId: 'ploy@example.com', actor: OWNER.email, kind: 'left', effectiveAt: NOW, recordedAt: NOW }));
    await expect(invite(fx, { email: 'ploy@example.com' })).rejects.toEqual(refusal('team_till_choice'));
    await expect(invite(fx, { email: 'not-an-email' })).rejects.toThrow();
    await expect(invite(fx, { email: 'mali@example.com', branch_ids: [] })).rejects.toEqual(refusal('team_branch'));
    // A Cyrillic letter that looks like an "a", and a letter nobody can see.
    for (const email of ['m\u0430li@example.com', 'mali\u200b@example.com']) await expect(invite(fx, { email })).rejects.toEqual(refusal('team_email'));
  });

  it('says so at Confirm when the branch was archived meanwhile', async () => {
    const fx = await setup();
    const card = await invite(fx);
    await fx.t.run(ctx => ctx.db.patch(fx.branchId, { state: 'archived' }));
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'team_branch' });
  });

  const chat = async (fx: Fx, ...said: { text: string; fromChoice?: true }[]) => {
    vi.stubEnv('ASK_AI_ENABLED', '1');
    return await fx.t.run(async ctx => {
      const threadId = await ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Team', createdAt: NOW, updatedAt: NOW });
      let messageId: Id<'staffAssistantMessages'> | undefined;
      for (const [seq, message] of said.entries()) messageId = await ctx.db.insert('staffAssistantMessages', { threadId, role: 'staff', createdAt: NOW + seq, ...message });
      await ctx.db.patch(threadId, { pendingTurn: { messageId: messageId!, startedAt: NOW } });
      return { threadId, messageId: messageId! };
    });
  };
  const fromChat = async (fx: Fx, email: string, ...said: Parameters<typeof chat>[1][]) => fx.t.mutation(internal.concierge.staffTasks.changes.prepareForThread, {
    ...await chat(fx, ...said), request: { kind: 'invite_teammate', args: { email, role: 'manager', branch_ids: [fx.branchId] } },
  });

  it('lets the chat invite only an address the owner wrote themselves', async () => {
    const fx = await setup();
    await expect(fromChat(fx, 'stranger@evil.example', { text: 'Any guest questions nobody answered?' })).rejects.toEqual(refusal('typed_not_given'));
    await expect(fromChat(fx, 'stranger@evil.example', { text: 'Invite stranger@evil.example', fromChoice: true })).rejects.toEqual(refusal('typed_not_given'));
    await expect(fromChat(fx, 'narin@example.com', { text: 'Invite xnarin@example.com as a manager' })).rejects.toEqual(refusal('typed_not_given'));
    expect((await fromChat(fx, 'narin@example.com', { text: 'Invite Narin@Example.com as a manager.' })).card.rows[0].value).toEqual({ type: 'text', text: 'narin@example.com' });
  });

  it('keeps the address out of the list of recent changes the AI reads', async () => {
    const fx = await setup();
    await confirmed(fx, (await invite(fx)).changeId);
    const { threadId } = await chat(fx, { text: 'What did I change?' });
    const answer = await fx.t.query(internal.concierge.staffAssistantTurn.recentChanges, { threadId });
    expect(answer).toContain('invite_teammate');
    expect(answer).not.toContain('narin@');
  });

  it('goes stale at Confirm when someone invited them meanwhile', async () => {
    const fx = await setup();
    const card = await invite(fx);
    await fx.owner.mutation(api.auth.staffAccess.setGrant, { email: 'narin@example.com', role: 'manager', branchIds: [fx.branchId], expectedGrant: null });
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'team_already_invited' });
    expect(await grantFor(fx)).toMatchObject({ role: 'manager' });
  });

  it('is for owners only', async () => {
    const fx = await asManager(await setup());
    await expect(invite(fx)).rejects.toThrow('Not authorized');
  });

  it('gives the chat the branches and nobody on the team', async () => {
    const fx = await setup();
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const threadId = await fx.t.run(ctx => ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Team', createdAt: NOW, updatedAt: NOW }));
    const answer = await fx.t.query(internal.concierge.staffAssistantTurn.readTool, { threadId, name: 'find_team_branches', args: {} });
    expect(JSON.parse(answer)).toEqual({ branches: [{ branch_id: fx.branchId, name: expect.any(String) }] });
  });
});
