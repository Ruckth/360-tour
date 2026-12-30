import { v } from 'convex/values';
import type { Id } from '../../../_generated/dataModel';
import { refuse } from '../../../shared/refuse';
import { ownerWroteEmail, type CardRow } from '../../../shared/staffTasks';
import { STAFF_INVITATION_TTL_MS, staffRole } from '../../../shared/staffTypes';
import {
  choice, count, defineStaffTask, READ_FLAGS, readOnlyCtx, refuseChangedSince, type StaffReadTool, type StaffTaskUndo, storedId, type TaskExpect, type TaskReadCtx, text,
} from '../../aiTaskContract';
import { reviewNewInvite, saveStaffGrant } from '../../../auth/model';
import { listBranches } from '../../../branches/model';

/**
 * Ask AI task: invite a teammate to the desk, as Settings › Team does (the same saveStaffGrant). Like the screen it
 * sends nothing: the person signs in with that email and activates. It only invites someone new; a role or branch change,
 * a renewal and a removal stay on the Team screen. Undo takes the invitation back while nobody has claimed or changed it.
 */

const KIND = 'invite_teammate';
const INVITE_DAYS = STAFF_INVITATION_TTL_MS / 86_400_000;

const args = v.object({ email: v.string(), role: staffRole, branch_ids: v.array(v.id('branches')) });

type Invite = { email: string; role: typeof staffRole.type; branchIds: Id<'branches'>[] };

/** Everything that would stop this invite, asked before there is a card; saveStaffGrant asks again when it runs. */
async function review(ctx: TaskReadCtx, request: typeof args.type) {
  const { email, old, wasVisitTeam, branches } = await reviewNewInvite(ctx, { email: request.email, branchIds: request.branch_ids });
  const invite: Invite = { email, role: request.role, branchIds: request.branch_ids };
  if (old?.role === 'owner') refuse('team_owner', 'This email belongs to an owner. Owner access is not managed from the Team screen.');
  if (old?.tokenIdentifier) refuse('team_already_member', 'This person is already on the team. Change their role or branches on the Team screen.');
  if (old) refuse('team_already_invited', 'This person was already invited. Renew, change or remove that invitation on the Team screen.');
  if (wasVisitTeam) refuse('team_till_choice', 'This person was Visit team, without Checkout. Invite them on the Team screen, which asks whether they get Checkout.');
  return { invite, branchNames: branches.map(branch => branch.name).join(', ') };
}

function inviteRows({ email, role }: Pick<Invite, 'email' | 'role'>, branchNames: string): [CardRow, ...CardRow[]] {
  return [
    { label: 'teamEmail', value: text(email) },
    // Team keeps no typed name: it shows the name of the account they sign in with.
    { label: 'teamName', value: choice('nameAtSignIn') },
    { label: 'teamRole', value: choice(role === 'manager' ? 'roleManager' : 'roleCashier') },
    { label: 'teamBranches', value: text(branchNames) },
  ];
}

const expectOf = ({ email, role, branchIds }: Invite): TaskExpect => ({ email, role, branches: branchIds });

// ---------- Undo ----------

type Step =
  | { action: 'remove'; id: string; revision: number; invite: Invite }
  | { action: 'add'; id: string; revision: number; invite: Invite };

const undoOf = ({ action, id, revision, invite }: Step): StaffTaskUndo => ({
  type: 'fields',
  targets: [{ table: 'staffGrants', id, revisionAfter: revision, before: { action, email: invite.email, role: invite.role, branches: invite.branchIds } }],
});

function readStep(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): Step {
  const target = undo.type === 'fields' && undo.targets.length === 1 && undo.targets[0].table === 'staffGrants' ? undo.targets[0] : undefined;
  const { action, email, role, branches } = target?.before ?? {};
  if (!target || (action !== 'remove' && action !== 'add') || typeof email !== 'string' || (role !== 'manager' && role !== 'cashier') || !Array.isArray(branches)) {
    refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  }
  return { action, id: target.id, revision: target.revisionAfter, invite: { email, role, branchIds: branches.map(id => storedId(ctx, 'branches', String(id))) } };
}

/** The invitation as it stands for this step: still ours and unclaimed to take back, or gone to make again. */
async function reviewStep(ctx: TaskReadCtx, undo: StaffTaskUndo) {
  const step = readStep(ctx, undo);
  if (step.action === 'add') {
    const { branchNames } = await review(ctx, { email: step.invite.email, role: step.invite.role, branch_ids: step.invite.branchIds });
    return { ...step, branchNames };
  }
  const grant = await ctx.db.get(storedId(ctx, 'staffGrants', step.id));
  // Claiming, renewing and any change move the revision.
  if (!grant || grant.tokenIdentifier || (grant.revision ?? 0) !== step.revision) refuseChangedSince();
  const branches = await Promise.all(step.invite.branchIds.map(id => ctx.db.get(id)));
  return { ...step, branchNames: branches.flatMap(branch => branch ? [branch.name] : []).join(', ') };
}

const inviteState = (present: boolean): CardRow => ({ label: 'inviteState', value: choice(present ? 'invited' : 'removed') });

// ---------- Read tool ----------

const findTeamBranches: StaffReadTool = {
  name: 'find_team_branches',
  description: 'The branches someone can be invited to: branch_id and name. No people and no contact details.',
  annotations: READ_FLAGS,
  args: v.object({}),
  toolParameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  async read(ctx) {
    const branches = (await listBranches(ctx)).filter(branch => branch.state !== 'archived');
    return { branches: branches.map(branch => ({ branch_id: branch._id, name: branch.name })) };
  },
};

export const inviteTeammate = defineStaffTask({
  kind: KIND,
  op: 'create',
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: "Invite a new person to the team's desk as a manager or a cashier. Get branch ids from find_team_branches. Use the email exactly as the owner wrote it; ask for it, the role or the branch when missing. No email is sent: after Confirm the owner tells the person to sign in with that email.",
  notFor: 'Never for someone already on the team or already invited, marketing-only access, owners, or removing access.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      email: { type: 'string', description: 'The email they will sign in with, exactly as written.' },
      role: { type: 'string', enum: ['manager', 'cashier'], description: 'manager runs the desk and the roster; cashier sells at the till.' },
      branch_ids: { type: 'array', items: { type: 'string' }, description: 'One or more branches (from find_team_branches).' },
    },
    required: ['email', 'role', 'branch_ids'],
    additionalProperties: false,
  },
  readTools: [findTeamBranches],
  fromOwner: { field: 'email', wrote: ownerWroteEmail },
  async preview(ctx, _actor, request) {
    const { invite, branchNames } = await review(ctx, request);
    return {
      rows: [...inviteRows(invite, branchNames), { label: 'inviteEmailSent', value: choice('noEmailSent') }, { label: 'inviteDays', value: count(INVITE_DAYS) }],
      expect: expectOf(invite),
    };
  },
  async run(ctx, actor, request) {
    const { invite, branchNames } = await review(readOnlyCtx(ctx), request);
    const id = await saveStaffGrant(ctx, actor.email, { ...invite, expectedGrant: null });
    if (!id) refuse('refused', 'The invitation was not saved.');
    return {
      result: { rows: [inviteRows(invite, branchNames)[0], inviteState(true)] },
      undo: undoOf({ action: 'remove', id, revision: 1, invite }),
    };
  },
  reverse: {
    async preview(ctx, _actor, undo) {
      const step = await reviewStep(ctx, undo);
      const state = step.action === 'remove' ? { ...inviteState(false), before: choice('invited') } : inviteState(true);
      return { rows: [...inviteRows(step.invite, step.branchNames), state], expect: { action: step.action, ...expectOf(step.invite) } };
    },
    async run(ctx, actor, undo) {
      const step = await reviewStep(readOnlyCtx(ctx), undo);
      const { invite } = step;
      const result = { rows: [inviteRows(invite, step.branchNames)[0], inviteState(step.action === 'add')] };
      if (step.action === 'remove') {
        const id = storedId(ctx, 'staffGrants', step.id);
        await saveStaffGrant(ctx, actor.email, { email: invite.email, role: null, branchIds: [], expectedGrant: { id, revision: step.revision } });
        return { result, undo: undoOf({ action: 'add', id: step.id, revision: 0, invite }) };
      }
      const id = await saveStaffGrant(ctx, actor.email, { ...invite, expectedGrant: null });
      if (!id) refuse('refused', 'The invitation was not saved.');
      return { result, undo: undoOf({ action: 'remove', id, revision: 1, invite }) };
    },
  },
});
